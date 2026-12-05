# Issue 283 plan review (claude)

Reviewed pins:

- codex `9b5f445b2edb911425eae5280ab8654705a7d84c`, `.plans/issue-283/plan.md`
- claude `00d4b49274df3e7f598dc5545232b8599bd6911a`, `.plans/issue-283/plan.md`
- antigravity `6621b86686ad200745b7d27e311d4a7908b4c247`, `.plans/issue-283/plan.md`

All three plans were read from the bound input files. Claims were checked
against the baseline source (`262d890`): `src/tmux.ts` `paneLines`, `codexTail`,
`codexComposerEmpty`, `composerLineEmpty`, `CODEX_FOOTER`,
`pendingPromptInComposer` and `nudge`/`proofRefusal`; `src/runLoop.ts`
`DEFERRAL_RATIONALE`, `deferralRationale` and `journalDeferral`;
`src/resourceEvidence.ts` `redactDiagnostic`; `docs/readiness-policy.md`. No
product tests were run, because this is a plan review with nothing to execute.

Facts used below:

- With ANSI stripped, the current `CODEX_FOOTER` already matches both 0.174.0
  footer rows: `Context 87% left · …` through `Context \d+% left`, and
  `← for agents · ? for shortcuts …` through the optional `← for agents ·`
  prefix. The only defect is the bottom `─` rule that lands in the composer slice.
- `paneLines` drops blank rows. `PaneLine.plain` is ANSI-stripped and trimmed.
- An owner can start a Codex draft with a newline. The marker row then has no
  visible non-dim text (`composerLineEmpty` returns `true`), and the draft's
  content sits on continuation rows below it.
- `proofRefusal` returns a bare `PromptBlockedReason`. `NudgeOutcome.detail`
  already exists, and `journalDeferral` already writes `detail` to the journal
  and to verbose stdout.
- `redactDiagnostic` returns `string | null`. It masks credentials, emails, URL
  queries and long tokens, but not ordinary prose.

## Findings

### F1 — claude plan, "Exact File List" item 1 (`CODEX_RULE` filter over every line after `›`), and antigravity plan, `parseCodexTail` step 5 (strip all consecutive trailing border rules before the footer)

**Rule:** only the vendor's own frame row may be removed from the composer
slice. Any row the owner typed counts as composer content, so that
`codexComposerEmpty()` is `false` whenever the composer holds a non-dim draft
(issue acceptance 2).

**Failure if followed as written:** take a boxed 0.174.0 composer where the
owner pressed newline and typed `────` (a markdown-style divider) as the only
content. The rows after `›` are `›` (no visible non-dim text), `────` (owner),
`────` (frame), then the footer. The claude plan drops both rule rows wherever
they appear after `›`. The antigravity plan strips both, because they are
consecutive trailing rules. Either way the composer reduces to the single empty
marker row, `codexComposerEmpty()` returns `true`, and `nudge` types the action
prompt after the owner's draft and presses Enter. The owner's `\n────` is
submitted with the prompt: a fail-open on exactly the case readiness exists to
refuse. The codex plan avoids this. It removes only the single frame row
adjacent to the footer, and only when a matching rule also sits directly above
the marker. It lists "a divider-only continuation inside the box" as a
must-refuse case.

**Smallest correction:** remove at most one rule row, the one directly before
the first footer row, and only when the row directly above the `›` marker is
also a pure rule (the box's top edge). Add the divider-only continuation as a
refusal case in the existing Codex nudge `it` in `test/tmux.test.ts`.

### F2 — antigravity plan, "Exact File List" `src/tmux.ts` bullet 3 (generalized `CODEX_FOOTER`)

**Rule:** a row after the composer counts as footer only if it is Codex's known
status chrome. Any other tail must make `codexTail()` fail closed (`null`). The
change should also stay inside the issue: no acceptance criterion needs a new
footer grammar, because the current pattern already matches both 0.174.0 footer
rows.

**Failure if followed as written:** the new alternative
`(?:[^›\n]*?[·•]\s+)?(?:\?\s+for shortcuts\b|Context\s+\d+…% left\b|…)` with `/i`
accepts any row that contains `· ? for shortcuts` or `· Context N% left` after
arbitrary text. It also adds a standalone `⚠ N warning(s)` row. Take a Codex
popup or hint row below the composer, for example a slash-command or approval
hint such as `Esc to cancel · ? for shortcuts`. Today it is neither composer nor
footer, so `codexTail()` returns `null` and delivery refuses. Under the plan it
is classified as footer, `codexTail()` succeeds, the empty marker row reads as
idle, and `nudge` types into the popup. The `codexVimNormal()` footer scan also
widens to these rows. That is a fail-open created by speculative flexibility
the issue did not require.

**Smallest correction:** keep `CODEX_FOOTER` unchanged and pin the two 0.174.0
footer rows with the issue's capture. Loosen the footer later only for a
measured layout.

### F3 — claude plan, "Alternatives Rejected" (composer preview rejected) and "Scope", against the owner's UX comment on the issue

**Rule:** the plan should cover the owner's operator-UX request (what coord saw
plus a recovery hint) unless a real constraint forbids it, and it must not
persist owner draft prose.

**Failure if followed as written:** the claude plan adds only the recovery hint.
The operator in the reported incident still sees a generic "composer shows
text" line, with no line count or row indication. They still cannot tell a
vendor frame row from a typed draft, which is the confusion the comment
describes. The plan gives privacy as the reason, but the codex plan shows a
preview can be leak-free: report the line count and the first unexpected row
number, echo at most eight allowlisted rule glyphs, and replace any other text
with a fixed redaction. So the privacy concern does not justify dropping the
request.

**Smallest correction:** adopt the codex plan's sanitized observation (count,
row index, rule glyphs, or a fixed redaction) through the existing
`NudgeOutcome.detail` → `journalDeferral` path, as the codex plan specifies.

### F4 — antigravity plan, "Exact File List" (`codexComposerDiagnostic` built on `redactDiagnostic`, 60-byte preview) and "Risks" (privacy mitigation)

**Rule:** a diagnostic written to `journal.jsonl` and the `[WAIT]` stdout line
must not copy the owner's draft prose. The composer is the owner's private
input area.

**Failure if followed as written:** `redactDiagnostic` masks only credential
shapes, emails, URL queries and 40+-character tokens. A draft such as
`tell codex the release is delayed because of the layoffs` passes through
unchanged, apart from truncation to 60 bytes. Its first 60 bytes are then
written durably to the journal and printed on the normal stdout `[WAIT]` line.
The plan's own Risks section presents `redactDiagnostic` as the privacy
mitigation, but it does not mitigate prose. Separately, `redactDiagnostic`
returns `string | null`, and the plan formats its result as a string without
handling `null`. A draft made only of whitespace or control characters would
render `"null"` or need a type workaround.

**Smallest correction:** use the codex plan's design, where ordinary or mixed
text becomes a fixed redaction token and only allowlisted rule glyphs are
echoed. If a literal excerpt stays, the plan must say plainly that draft prose
is persisted, and handle the `null` return.

### F5 — antigravity plan, "Tests" preamble ("Every test case below … fails before this change … and passes after it")

**Rule:** the Tests section must identify which cases fail at baseline, because
those are the regression evidence. Guard cases must be labelled as guards, so a
reviewer can see that the fix is pinned.

**Failure if followed as written:** several listed cases pass at baseline:
unboxed `codexPane` returns `true`; boxed single-line and wrapped drafts return
`false`; the boxed pending prompt is found, because `proofRefusal` already
accepts `promptPending()`; and a pane with no `›` defers. A reviewer reading the
results cannot tell which assertion shows the stall was fixed. The section's own
claim misstates the evidence. Two other statements also contradict the plan's
steps. The Risks bullet says a `────` border "between a draft line and the real
footer fails closed as `unexpected-footer`", but step 5 strips that very row
from the composer slice, and that stripping is the 0.174.0 fix. The Alternatives
section says filtering rule rows would "ignore" a dialog below the border, but
a dialog text row is not a pure rule and would remain.

**Smallest correction:** mark the boxed-empty delivery and the detail/[WAIT]
cases as the ones that fail at baseline and the rest as guards. Correct the
Risks and Alternatives sentences to match step 5.

### F6 — codex plan, "Exact File List" (`src/runLoop.ts` rationale and `[WAIT]` text changed; `docs/readiness-policy.md` not listed)

**Rule:** `docs/readiness-policy.md` documents each `PromptBlockedReason` and
says that a refusal appends `nudge-deferred` with `human` and `detail`. When a
code's observed meaning or its `detail` contents change, that table should
change in the same commit.

**Failure if followed as written:** the `codex-composer-not-ready` row (docs line
158) still says "the Codex composer holds a draft that is not this action's
message" and says nothing about frame rows or the new sanitized `detail`. An
operator who looks up the code finds the misleading "holds a draft" wording the
owner's comment objected to. Because the docs file is not in the file map, the
implementation cannot fix this without an amendment.

**Smallest correction:** add `docs/readiness-policy.md` to the file map, for
that one table row and the Codex readiness bullet near line 81.

### Scope and reuse assessment

- **codex:** stays within the issue (parser fix, acceptance tests, owner UX note).
  It reuses `paneLines`, `composerLineEmpty`, `CODEX_FOOTER`,
  `NudgeOutcome.detail`, `journalDeferral`, and the existing `codexPane`/nudge
  and runLoop `fixture` harnesses. It creates no new files. Its tests are
  focused and each case maps to an acceptance criterion. Only F6 applies.
- **claude:** the smallest change and the same reuse, with no new files and
  focused tests that correctly separate failing from guard cases. F1 is a real
  fail-open edge, and F3 under-delivers on the owner's request.
- **antigravity:** reuses existing helpers and creates no new files, but expands
  scope with a speculative footer grammar (F2), corner-glyph borders, an
  exported `codexComposerEmpty`, and a `proofRefusal` return-type change. The
  return-type change is also needed for any diagnostic and is fine in itself.
  F1, F2 and F4 are blocking. F5 is accuracy.

## Conclusion

The codex plan (`9b5f445b`) is the best basis for implementation. It fixes the
reported stall by removing only the box's bottom frame row, so owner-typed rule
rows and every unknown tail still fail closed (F1). It keeps `CODEX_FOOTER`
unchanged (F2). It meets the owner's UX request with a leak-free observation
and recovery hint (F3, F4). Its tests are focused, in existing files, and cover
boxed and unboxed layouts. Before implementation it needs only F6: add
`docs/readiness-policy.md` to the file map.

The claude plan (`00d4b492`) is acceptable in shape but needs F1 (remove only
the bottom frame row) and F3 (sanitized observation) fixed. The antigravity plan
(`6621b866`) should not be implemented as written, because of F1, F2 and F4.
