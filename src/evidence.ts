import { addCheckCommands } from "./checkAmendments.js";
import { isCoordinationEvidencePath } from "./changeClassification.js";
import type { CheckProposal } from "./protocol.js";
import { agentFacingSubject } from "./agentLanguage.js";
import { sha256 } from "./hash.js";
import type { FetchResult } from "./mirror.js";
import {
  BASE_PATH_SEGMENT_PATTERN,
  COORDINATION_ROOT_SEGMENTS,
  finalizationArtifactSchema,
  followUpIssueArtifactSchema,
  implementationReadyArtifactSchema,
  isProductPathSegment,
  participationReadyArtifactSchema,
  planAmendmentRequestSchema,
  parseJsonWithSchema,
  revisionReadyArtifactSchema,
  validateCommonArtifactFields
} from "./protocol.js";
import type { BoundInput, EvidenceObservation, InternalOrder } from "./steps.js";
import type { PinValidationResult } from "./pinValidation.js";

export type EvidenceMirror = {
  fetchBranch(branch: string): Promise<FetchResult>;
  isReachable(sha: string, ref: string): Promise<boolean>;
  isAncestor(base: string, tip: string): Promise<boolean>;
  readBlob(sha: string, path: string, options?: { regularFileOnly?: boolean }): Promise<string | null>;
  changedPaths(base: string, tip: string): Promise<string[]>;
  validatePhasePin(params: {
    pin: string;
    tip: string;
    issue: number;
    subject: string;
    ref: string;
  }): Promise<PinValidationResult>;
};

const canonicalInputs = (inputs: readonly BoundInput[]): string =>
  [...inputs]
    .sort((left, right) =>
      `${left.kind}\0${left.agent}\0${left.commitSha}\0${left.path}`.localeCompare(
        `${right.kind}\0${right.agent}\0${right.commitSha}\0${right.path}`
      )
    )
    .map((input) => `${input.kind}\0${input.agent}\0${input.commitSha}\0${input.path}`)
    .join("\n");

export const computeInputSetHash = (inputs: readonly BoundInput[]): string => sha256(canonicalInputs(inputs));

/** Revision feedback is hashed with the inputs, but does not authorize product ancestry. */
export const revisionProductInputs = (inputs: readonly BoundInput[]): BoundInput[] =>
  inputs.filter((input) => input.kind === "implementation" || input.kind === "prior-revision");

const markdownSection = (raw: string, alternatives: readonly string[]): boolean =>
  alternatives.some((heading) => new RegExp(`^#{1,6}\\s+${heading}\\s*$`, "im").test(raw));

const REUSE_SECTION_HEADINGS = ["Reuse and Scope", "Reuse", "Scope and Reuse"] as const;

const checkPlan = (raw: string): string[] => {
  // Legacy "Exact File Map" (and aliases) still satisfy both of the split list headings.
  const fileListAliases = [
    "(?:Exact )?File (?:Map|Creation Order)",
    "Proposed Architecture"
  ] as const;
  const required: readonly (readonly string[])[] = [
    ["Exact File List to be changed or deleted", ...fileListAliases],
    ["Exact file list to be created", ...fileListAliases],
    [...REUSE_SECTION_HEADINGS],
    ["Tests?", "Validation"],
    ["Alternatives?(?: Rejected)?"],
    ["Risks?(?: and Mitigations)?"],
    ["Conclusion"]
  ];
  return required
    .filter((headings) => !markdownSection(raw, headings))
    .map((headings) => `plan is missing a non-empty ${headings[0]} section`);
};

/**
 * True when a backticked plan token is a repository-relative file-map path.
 *
 * Nested paths (`packages/…`, `apps/…`, `src/…`) and directory globs (`dir/`,
 * `dir/**`) are accepted regardless of the first directory name, including
 * framework route segments (`app/[id]/page.tsx`, `app/(group)/page.tsx`). A
 * single segment stays on the plain pattern and is kept only when it looks
 * like a root file (`package.json`) or names a directory, so identifiers
 * (`VIDEO_DOMAINS`, `toDomain`) and code (`items[0]`, `fn(x)`) are not paths.
 * Shell variables, command substitutions, and `$`-prefixed import aliases in
 * prose (`$HOME/…`, `$(pwd)/…`, `$lib/…`) are not paths either; a route such
 * as `app/routes/$id.tsx` keeps its `$` below the first segment. A genuine
 * root `$` directory can still be added through an amendment request.
 */
export const isFileMapPath = (candidate: string): boolean => {
  if (candidate.includes(" ") || candidate.startsWith("/")) return false;
  const glob = candidate.endsWith("/**");
  const directory = !glob && candidate.endsWith("/");
  const body = glob ? candidate.slice(0, -3) : directory ? candidate.slice(0, -1) : candidate;
  if (body === "" || body.startsWith("/") || body.endsWith("/") || body.includes("//")) return false;
  const segments = body.split("/");
  if (COORDINATION_ROOT_SEGMENTS.has((segments[0] ?? "").toLowerCase())) return false;
  if (!segments.every(isProductPathSegment)) return false;
  if (segments.length >= 2) {
    return !(segments[0] ?? "").startsWith("$") && !segments.some((segment) => segment.includes("$("));
  }
  return BASE_PATH_SEGMENT_PATTERN.test(body) && (glob || directory || body.includes("."));
};

/**
 * Expand one bash-style brace group (`dir/{a,b}.sh` → `dir/a.sh`, `dir/b.sh`).
 * Nested or malformed braces are left unchanged so `isFileMapPath` can reject them.
 */
export const expandFileMapBraces = (candidate: string): string[] => {
  const matched = /^([^{}\n]*)\{([^{}\n]+)\}([^{}\n]*)$/.exec(candidate);
  if (matched === null) return [candidate];
  const prefix = matched[1] ?? "";
  const body = matched[2] ?? "";
  const suffix = matched[3] ?? "";
  const alternatives = body.split(",");
  if (alternatives.length < 2 || alternatives.some((part) => part === "")) return [candidate];
  return alternatives.map((part) => `${prefix}${part}${suffix}`);
};

const DISPOSITIONS = "Review Dispositions";

function* markdownLines(raw: string) {
  let fence: string | undefined;
  for (const line of raw.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const run = marker?.[1];
    const info = marker?.[2] ?? "";
    // A backtick fence cannot have backticks in its info string. Treating
    // an inline span as a fence would hide the next section heading.
    const opensFence = run !== undefined && !(run.startsWith("`") && info.includes("`"));
    if (fence !== undefined || opensFence) {
      if (fence === undefined) fence = run;
      else if (run?.startsWith(fence) && info.trim() === "") fence = undefined;
      yield { line, fenced: true };
    } else {
      yield { line, fenced: false };
    }
  }
}

/**
 * Remove named Markdown sections while retaining every other line. A section
 * ends at the next sibling-or-parent ATX heading. A depth-1 section also ends
 * at the next heading because accepted plan sections may use depth 2 beneath it.
 */
const stripSections = (raw: string, headings: readonly string[]): { kept: string; removed: string[] } => {
  const targets = new Set(headings.map((heading) => heading.toLowerCase()));
  const kept: string[] = [];
  const removed: string[] = [];
  let skippedDepth: number | null = null;
  for (const { line, fenced } of markdownLines(raw)) {
    if (fenced) {
      // Preserve ordinary file-map examples, but quoted headings and IDs
      // inside a disposition must neither end the section nor count as evidence.
      if (skippedDepth === null) kept.push(line);
      continue;
    }
    const matched = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    const depth = matched?.[1]?.length;
    if (skippedDepth !== null) {
      if (depth === undefined || (skippedDepth > 1 && depth > skippedDepth)) {
        removed[removed.length - 1] += line + "\n";
        continue;
      }
      skippedDepth = null;
    }
    const title = matched?.[2]?.trim().toLowerCase();
    if (depth !== undefined && title !== undefined && targets.has(title)) {
      skippedDepth = depth;
      removed.push("");
      continue;
    }
    kept.push(line);
  }
  return { kept: kept.join("\n"), removed };
};

export const extractApprovedPaths = (raw: string): string[] => {
  const paths = new Set<string>();
  for (const match of stripSections(raw, [...REUSE_SECTION_HEADINGS, DISPOSITIONS]).kept.matchAll(/`([^`\n]+)`/g)) {
    const candidate = match[1];
    if (candidate === undefined) continue;
    for (const expanded of expandFileMapBraces(candidate)) {
      if (isFileMapPath(expanded)) paths.add(expanded);
    }
  }
  return [...paths].sort();
};

const checkReview = (raw: string): string[] => {
  const missing: string[] = [];
  if (!markdownSection(raw, ["Findings", "Review Findings"])) missing.push("review is missing a Findings section");
  if (!markdownSection(raw, ["Verdict", "Conclusion"])) missing.push("review is missing a Verdict section");
  return missing;
};

export const COMPARISON_CRITERIA = [
  ["Correctness", 35], ["Coverage", 20], ["Regression", 15],
  ["Test quality", 15], ["Simplicity", 10], ["Scope", 5]
] as const;

export const COMPARISON_COLUMNS = [
  "Agent", "Pin", ...COMPARISON_CRITERIA.map(([name, weight]) => `${name} ${weight}`),
  "Earned", "Unknown", "Max", "Critical"
];

const filled = (value: string): boolean =>
  !/^(?:[-.?\s]*|none|n\/a|tbd|todo|unknown|<[^>]*>)$/i.test(value.trim());

const validSource = (source: string, candidate: BoundInput, order: InternalOrder): boolean => {
  if (!filled(source)) return false;
  const check = /^(recorded-check|check) (.+) exit (-?\d+)$/.exec(source);
  if (check) {
    const [, form, rawName, exit] = check;
    const name = rawName.trim();
    if (!filled(name) || !Number.isSafeInteger(Number(exit))) return false;
    const recorded = order.candidateResults?.find(row =>
      row.agent === candidate.agent && row.commitSha === candidate.commitSha
    )?.results.find(result => result.name === name);
    return recorded ? recorded.exitCode === Number(exit) : form === "check";
  }
  const detail = /^(?:requirement|repro) (.+)$/.exec(source);
  if (detail) return filled(detail[1]);
  const file = /^([^\s:]+):[1-9]\d*$/.exec(source);
  return file !== null && filled(file[1]);
};

type ComparisonNote = { agent: string; criterion: string; kind: string };

// Only the bullet prefix and adjacent field labels are structural. The source
// and finding can contain commands with pipes, logical OR, or embedded colons.
const comparisonNotes = (lines: string[], candidates: BoundInput[], order: InternalOrder, errors: string[]): ComparisonNote[] => {
  const notes: ComparisonNote[] = [];
  for (const [index, line] of lines.entries()) {
    if (!/^\s*-\s+\S+\s+\/\s+/.test(line)) continue;
    const match = /^\s*-\s+(\S+)\s+\/\s+([^/]+?)\s+\/\s+(observed|risk|unknown|critical):\s*(.*)$/.exec(line);
    const candidate = candidates.find(input => input.agent === match?.[1]);
    const location = `comparison note on line ${index + 1}`;
    if (!match || !candidate || !COMPARISON_CRITERIA.some(([name]) => name === match[2])) {
      errors.push(`${location} must name a bound agent, criterion and evidence kind`);
      continue;
    }
    const [, agent, criterion, kind, source] = match;
    const key = `${location} (${agent} / ${criterion})`;
    if (kind === "unknown") {
      if (!filled(source)) errors.push(`${key} must identify the missing evidence`);
    } else if (!validSource(source.trim(), candidate, order)) {
      errors.push(`${key} needs file:line, requirement, repro or a check consistent with the recorded results`);
    }
    const labels = kind === "unknown" ? ["Resolve"] : kind === "critical" ? ["Finding", "Repair"] : ["Finding"];
    for (const [offset, label] of labels.entries()) {
      const field = /^\s+(Finding|Repair|Resolve):\s*(.*)$/.exec(lines[index + offset + 1] ?? "");
      if (!field || field[1] !== label || !filled(field[2])) errors.push(`${key} needs an indented ${label}: line`);
    }
    notes.push({ agent, criterion, kind });
  }
  return notes;
};

const checkAssessment = (row: string[], notes: ComparisonNote[], errors: string[]): void => {
  const [agent] = row;
  const last = row[row.length - 1];
  const flags = last === "none" ? [] : last.split(",").map(name => name.trim());
  const critical = new Set(notes.filter(note => note.kind === "critical").map(note => note.criterion));
  if (flags.length !== critical.size || [...critical].some(name => !flags.includes(name))) {
    errors.push(`${agent} Critical must list exactly the criteria with critical notes, or none`);
  }
  if (!notes.length) errors.push(`${agent} needs at least one evidence note`);
  let quarters = 0;
  let unknown = 0;
  for (const [index, [name, weight]] of COMPARISON_CRITERIA.entries()) {
    const rating = row[index + 2];
    const kinds = notes.filter(note => note.criterion === name).map(note => note.kind);
    const label = `${agent} / ${name}`;
    if (rating === "unknown") {
      if (!kinds.length || kinds.some(kind => kind !== "unknown")) errors.push(`${label} needs only unknown notes with a resolution`);
      unknown += weight;
      continue;
    }
    if (!/^[0-4]$/.test(rating)) {
      errors.push(`${label} must be 0, 1, 2, 3, 4 or unknown`);
      return; // No meaningful total until all ratings are valid.
    }
    if (kinds.includes("unknown")) errors.push(`${label} has an unknown note but a numeric rating`);
    if (rating !== "4" && !kinds.length) errors.push(`${label} needs evidence for the deduction`);
    if (rating === "0" && !kinds.includes("observed") && !critical.has(name)) errors.push(`${label} needs an observed failure`);
    if (rating === "4" && critical.has(name)) errors.push(`${label} cannot have a critical failure at full credit`);
    quarters += weight * Number(rating);
  }
  const earned = quarters / 4;
  for (const [index, expected] of [earned, unknown, earned + unknown].entries()) {
    const column = 2 + COMPARISON_CRITERIA.length + index;
    // All possible points are exact quarters. Permit trailing zeros, never rounding.
    if (!/^\d+(?:\.\d{1,2}0*)?$/.test(row[column]) || Number(row[column]) !== expected) {
      errors.push(`${agent} ${COMPARISON_COLUMNS[column]} must be ${expected}`);
    }
  }
};

const checkComparison = (raw: string, order: InternalOrder): string[] => {
  // Evidence can follow a sibling heading. Plan-specific section boundaries do not apply.
  const lines = Array.from(markdownLines(raw), ({ line, fenced }) => fenced ? "" : line);
  const visible = lines.join("\n");
  const errors: string[] = [];
  if (!markdownSection(visible, ["Comparison", "Findings"])) {
    errors.push(
      "comparison is missing a Comparison or Findings section (use a heading line that is exactly `## Comparison` or `## Findings`, with no subtitle on that line)"
    );
  }
  const candidates = order.inputs.filter(input => input.kind === "implementation");
  const citations = new Set(visible.match(/\b[a-f0-9]{40}\b/g) ?? []);
  for (const input of order.inputs) {
    if (!citations.has(input.commitSha)) errors.push(input.kind === "implementation"
      ? `comparison does not cite implementation pin ${input.commitSha}`
      : `cite the ${input.kind} document ${input.commitSha} outside the comparison table`);
  }

  const notes = comparisonNotes(lines, candidates, order, errors);
  const rows = lines.map(line => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim()));
  const width = COMPARISON_COLUMNS.length;
  const headers = rows.flatMap((row, index) =>
    row.length === width && row.every((cell, i) => cell === COMPARISON_COLUMNS[i]) ? [index] : []);
  if (headers.length !== 1) return [...errors, "use exactly one comparison table with the supplied header and weights"];
  const header = headers[0];
  const separator = rows[header + 1];
  if (separator?.length !== width || !separator.every(cell => /^:?-+:?$/.test(cell))) {
    return [...errors, "the comparison header needs a Markdown separator for each column"];
  }

  const seen = new Set<string>();
  let end = header + 2;
  while (end < rows.length && lines[end].includes("|") && !/^\s*-\s+/.test(lines[end])) {
    const row = rows[end++];
    const [agent, pin] = row;
    const candidate = candidates.find(input => input.agent === agent && input.commitSha === pin);
    if (row.length !== width || !candidate || seen.has(agent)) {
      errors.push(`comparison line ${end} must have ${width} cells and a unique bound agent with its exact implementation pin`);
      continue;
    }
    seen.add(agent);
    checkAssessment(row, notes.filter(note => note.agent === agent), errors);
  }
  for (const candidate of candidates) {
    if (!seen.has(candidate.agent)) errors.push(`missing comparison row for ${candidate.agent} at ${candidate.commitSha}`);
  }
  for (const [i, row] of rows.entries()) {
    if ((i < header || i >= end) && row.length === width &&
        (candidates.some(input => input.agent === row[0]) || /^[a-f0-9]{40}$/.test(row[1]))) {
      errors.push(`comparison line ${i + 1} is outside the rubric table`);
    }
  }
  return errors;
};

const approvedTreeRoot = (pattern: string): string => {
  if (pattern.endsWith("/**")) return pattern.slice(0, -3).replace(/\/+$/, "");
  if (pattern.endsWith("/")) return pattern.slice(0, -1);
  return pattern;
};

/** Git records a directory delete as a change to every file under it. A map entry names that tree. */
const matchesApprovedPath = (path: string, approved: readonly string[], exact: readonly string[] = []): boolean =>
  approved.some((pattern) => {
    if (exact.includes(pattern)) return path === pattern;
    const root = approvedTreeRoot(pattern);
    return root.length > 0 && (path === root || path.startsWith(`${root}/`));
  });

const isCurrentIssueCoordinationPath = (path: string, issue: number): boolean =>
  [`.plans/issue-${issue}/`, `.signals/issue-${issue}/`, `.code-reviews/issue-${issue}/`].some((prefix) =>
    path.startsWith(prefix)
  );

const rejected = (order: InternalOrder, sha: string, outstanding: readonly string[]): EvidenceObservation => ({
  agent: order.agent,
  actionId: order.actionId,
  submissionSha: sha,
  status: "rejected",
  outstanding
});

const satisfied = (
  order: InternalOrder,
  sha: string,
  extra: Pick<
    EvidenceObservation,
    "productPin" | "disposition" | "approvedPaths" | "choice" | "checkResults" | "checkProposal"
  > = {}
): EvidenceObservation => ({
  agent: order.agent,
  actionId: order.actionId,
  submissionSha: sha,
  status: "satisfied",
  outstanding: [],
  ...extra
});

const proposalErrors = async (proposal: CheckProposal | undefined, pin: string, order: InternalOrder, mirror: EvidenceMirror): Promise<string[]> => {
  if (!proposal) return [];
  const errors: string[] = [];
  if (proposal.implementationCommitSha !== pin) errors.push("checkProposal must name the submission's exact product pin");
  for (const path of proposal.entryPointPaths) {
    if (isCoordinationEvidencePath(path) || path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === "..") ||
        await mirror.readBlob(pin, path, { regularFileOnly: true }) === null) {
      errors.push(`checkProposal entry point is not a safe product file at its pin: ${path}`);
    }
  }
  try { addCheckCommands(order.requiredChecks ?? [], [proposal]); }
  catch (error) { errors.push(String(error)); }
  return errors;
};

const commonErrors = (
  artifact: { issue: number; issueSessionId: string; agent: string },
  order: InternalOrder
): string[] => validateCommonArtifactFields(artifact, order);

const inputHashErrors = (actual: string, order: InternalOrder): string[] =>
  actual === computeInputSetHash(order.inputs) ? [] : ["artifact inputSetHash does not match the bound action inputs"];

const scopeErrors = (actual: string | undefined, order: InternalOrder): string[] =>
  (order.scopeRequired === true && actual === undefined) || (actual !== undefined && actual !== order.scopeHash)
    ? ["artifact scopeHash does not match the current approved file map; use the current action"] : [];

const pinErrors = async (
  pin: string,
  submissionSha: string,
  ref: string,
  order: InternalOrder,
  mirror: EvidenceMirror
): Promise<string[]> => {
  const outstanding: string[] = [];
  if (pin === submissionSha) outstanding.push("product pin must differ from the coordination signal commit");
  if (!(await mirror.isReachable(pin, ref))) outstanding.push(`pinned commit ${pin} is not reachable from ${order.branch}`);
  if (!(await mirror.isAncestor(order.baselineSha, pin))) outstanding.push("pinned commit does not descend from the issue baseline");
  if (!(await mirror.isAncestor(pin, submissionSha))) outstanding.push("coordination signal commit does not descend from its product pin");
  const phase = await mirror.validatePhasePin({
    pin,
    tip: submissionSha,
    issue: order.issue,
    subject: agentFacingSubject(order.evidenceId),
    ref: order.branch
  });
  if (!phase.ok) outstanding.push(phase.details);
  return outstanding;
};

export const evaluateEvidence = async (
  order: InternalOrder,
  submissionSha: string,
  mirror: EvidenceMirror,
  assertAuthority: () => void = () => undefined
): Promise<EvidenceObservation> => {
  if (order.submissionMode === "response") {
    return rejected(order, submissionSha, ["ballot steps cannot be satisfied through a repository artifact"]);
  }
  const requiredPath = order.requiredPath;
  const fetched = await mirror.fetchBranch(order.branch);
  assertAuthority();
  if (!fetched.ok) {
    if (!fetched.transient) {
      return rejected(order, submissionSha, [`expected origin branch ${order.branch} could not be fetched: ${fetched.error}`]);
    }
    return {
      agent: order.agent,
      actionId: order.actionId,
      submissionSha,
      status: "retry",
      outstanding: [`origin fetch failed${fetched.error === "" ? "" : `: ${fetched.error}`}`]
    };
  }
  const reachable = await mirror.isReachable(submissionSha, fetched.ref);
  assertAuthority();
  if (!reachable) {
    return rejected(order, submissionSha, [`submission ${submissionSha} is not reachable from origin/${order.branch}`]);
  }
  const blob = await mirror.readBlob(submissionSha, requiredPath);
  assertAuthority();
  if (blob === null) return rejected(order, submissionSha, [`required artifact ${requiredPath} is missing`]);

  if (order.stepId === "R4.implement" || order.stepId === "R6.revise") {
    let isRequest = false;
    try { isRequest = (JSON.parse(blob) as { artifact?: unknown })?.artifact === "plan-amendment-request"; } catch { /* ready-signal parsing reports malformed JSON */ }
    if (isRequest) {
      const parsed = parseJsonWithSchema(blob, planAmendmentRequestSchema);
      if (!parsed.ok) return rejected(order, submissionSha, [`invalid amendment request: ${parsed.error}`]);
      const request = parsed.value;
      const errors = [...commonErrors(request, order), ...inputHashErrors(request.inputSetHash, order), ...scopeErrors(request.scopeHash, order)];
      if (request.actionId !== order.actionId) errors.push("amendment request actionId does not match the current action");
      if (order.approvedPaths.length === 0) errors.push("no selected plan file map is available");
      for (const entry of request.additionalPaths) {
        if (matchesApprovedPath(entry.path, order.approvedPaths, order.exactApprovedPaths)) errors.push(`path is already approved: ${entry.path}`);
      }
      return errors.length === 0 ? { ...satisfied(order, submissionSha), amendmentRequest: request } : rejected(order, submissionSha, errors);
    }
  }

  if (order.evidenceId === "plan-published" || order.evidenceId === "plan-revision-published") {
    const sections = stripSections(blob, [DISPOSITIONS]);
    const errors = checkPlan(sections.kept);
    if (order.evidenceId === "plan-revision-published") {
      const prior = order.inputs.find((input) => input.kind === "selected-plan" && input.agent === order.agent);
      if (!prior || prior.commitSha === submissionSha || !(await mirror.isAncestor(prior.commitSha, submissionSha))) {
        errors.push("revised plan must be a new commit descending from the selected plan");
      }
      assertAuthority();
      const body = sections.removed[0]?.trim();
      if (!body || sections.removed.length !== 1) {
        errors.push("revised plan requires exactly one non-empty Review Dispositions section");
      } else {
        for (const review of order.inputs.filter((input) => input.kind === "review")) {
          if (!body.includes(review.commitSha)) errors.push(`Review Dispositions must cite review ${review.commitSha}`);
        }
        for (const id of order.requiredChangeIds ?? []) {
          if (!body.includes(id)) errors.push(`Review Dispositions must account for ${id}`);
        }
      }
    }
    const approvedPaths = extractApprovedPaths(blob);
    if (approvedPaths.length === 0) errors.push("plan file map does not name any repository paths in backticks");
    return errors.length === 0
      ? { ...satisfied(order, submissionSha), approvedPaths }
      : rejected(order, submissionSha, errors);
  }
  if (order.evidenceId === "review-published") {
    const errors = checkReview(blob);
    for (const input of order.inputs) {
      if (!blob.includes(input.commitSha)) errors.push(`review does not cite bound ${input.kind} commit ${input.commitSha}`);
    }
    return errors.length === 0 ? satisfied(order, submissionSha) : rejected(order, submissionSha, errors);
  }
  if (order.evidenceId === "comparison-published") {
    const errors = checkComparison(blob, order);
    return errors.length === 0 ? satisfied(order, submissionSha) : rejected(order, submissionSha, errors);
  }

  if (order.evidenceId === "join-published") {
    const parsed = parseJsonWithSchema(blob, participationReadyArtifactSchema);
    if (!parsed.ok) return rejected(order, submissionSha, [`invalid participation-readiness artifact: ${parsed.error}`]);
    const errors = commonErrors(parsed.value, order);
    if (parsed.value.baselineSha !== order.baselineSha) errors.push("participation-readiness baselineSha does not match the issue baseline");
    if (parsed.value.automationDigest !== order.automationDigest) errors.push("participation-readiness automationDigest does not match");
    return errors.length === 0 ? satisfied(order, submissionSha) : rejected(order, submissionSha, errors);
  }

  if (order.evidenceId === "implementation-pinned") {
    const parsed = parseJsonWithSchema(blob, implementationReadyArtifactSchema);
    if (!parsed.ok) return rejected(order, submissionSha, [`invalid implementation-ready artifact: ${parsed.error}`]);
    const errors = [
      ...commonErrors(parsed.value, order),
      ...inputHashErrors(parsed.value.inputSetHash, order),
      ...scopeErrors(parsed.value.scopeHash, order),
      ...(await pinErrors(parsed.value.implementationCommitSha, submissionSha, fetched.ref, order, mirror))
    ];
    errors.push(...await proposalErrors(parsed.value.checkProposal, parsed.value.implementationCommitSha, order, mirror));
    const approved = order.approvedPaths;
    if (approved.length === 0) errors.push("no selected plan file map is available");
    if (JSON.stringify([...parsed.value.approvedPaths].sort()) !== JSON.stringify([...approved].sort())) {
      errors.push("implementation approvedPaths do not match the selected plan file map");
    }
    if (errors.length === 0) {
      const changed = await mirror.changedPaths(order.baselineSha, parsed.value.implementationCommitSha);
      const disallowed = changed.filter(
        (path) => !isCurrentIssueCoordinationPath(path, order.issue) && !matchesApprovedPath(path, approved, order.exactApprovedPaths)
      );
      if (disallowed.length > 0) errors.push(`implementation changes paths outside the approved file map: ${disallowed.join(", ")}`);
    }
    return errors.length === 0
      ? satisfied(order, submissionSha, { productPin: parsed.value.implementationCommitSha, checkProposal: parsed.value.checkProposal })
      : rejected(order, submissionSha, errors);
  }

  if (order.evidenceId === "revision-pinned") {
    const parsed = parseJsonWithSchema(blob, revisionReadyArtifactSchema);
    if (!parsed.ok) return rejected(order, submissionSha, [`invalid revision-ready artifact: ${parsed.error}`]);
    const errors = [
      ...commonErrors(parsed.value, order),
      ...inputHashErrors(parsed.value.inputSetHash, order),
      ...scopeErrors(parsed.value.scopeHash, order),
      ...(await pinErrors(parsed.value.revisedBranchHead, submissionSha, fetched.ref, order, mirror))
    ];
    errors.push(...await proposalErrors(parsed.value.checkProposal, parsed.value.revisedBranchHead, order, mirror));
    if (parsed.value.round !== order.round) errors.push(`revision round must be ${order.round ?? 1}`);
    if (order.approvedPaths.length === 0) errors.push("no selected plan file map is available");
    const expectedPins = revisionProductInputs(order.inputs).map((input) => input.commitSha).sort();
    if (JSON.stringify([...parsed.value.basedOn].sort()) !== JSON.stringify(expectedPins)) errors.push("revision basedOn pins do not equal bound inputs");
    if (expectedPins.length !== 1) errors.push("revision must be based on exactly one authorized product pin");
    const inputPin = expectedPins[0];
    if (inputPin !== undefined && !(await mirror.isAncestor(inputPin, parsed.value.revisedBranchHead))) {
      errors.push("revised product pin does not descend from its exact authorized input pin");
    }
    if (inputPin !== undefined) {
      const changed = await mirror.changedPaths(inputPin, parsed.value.revisedBranchHead);
      const disallowed = changed.filter(
        (path) => !isCurrentIssueCoordinationPath(path, order.issue) && !matchesApprovedPath(path, order.approvedPaths, order.exactApprovedPaths)
      );
      if (disallowed.length > 0) errors.push(`revision changes paths outside the approved file map: ${disallowed.join(", ")}`);
    }
    return errors.length === 0
      ? satisfied(order, submissionSha, { productPin: parsed.value.revisedBranchHead, checkProposal: parsed.value.checkProposal })
      : rejected(order, submissionSha, errors);
  }

  if (order.evidenceId === "follow-up-published") {
    const parsed = parseJsonWithSchema(blob, followUpIssueArtifactSchema);
    if (!parsed.ok) return rejected(order, submissionSha, [`invalid follow-up receipt: ${parsed.error}`]);
    const receipt = parsed.value;
    const errors = [...commonErrors(receipt, order), ...inputHashErrors(receipt.inputSetHash, order)];
    if (receipt.actionId !== order.actionId) errors.push("follow-up receipt actionId does not match the current action");
    if (receipt.round !== order.round) errors.push("follow-up receipt round does not match");
    const revision = order.inputs.find((input) => input.kind === "revision");
    if (revision?.commitSha !== receipt.revisionCommitSha) errors.push("follow-up receipt must cite the bound final revision");
    if (!order.inputs.some((input) => input.kind === "consensus-ballot" && input.agent === order.agent)) {
      errors.push("follow-up receipt needs your published final ballot");
    }
    return errors.length === 0 ? { ...satisfied(order, submissionSha), followUpRequest: receipt }
      : rejected(order, submissionSha, errors);
  }

  const parsed = parseJsonWithSchema(blob, finalizationArtifactSchema);
  if (!parsed.ok) return rejected(order, submissionSha, [`invalid finalization artifact: ${parsed.error}`]);
  const errors = commonErrors(parsed.value, order);
  if (parsed.value.finalSha === submissionSha) errors.push("final cleanup pin must differ from the coordination signal commit");
  if (!(await mirror.isReachable(parsed.value.finalSha, fetched.ref))) errors.push("final cleanup pin is not reachable from the expected origin branch");
  if (!(await mirror.isAncestor(parsed.value.finalSha, submissionSha))) errors.push("finalization signal does not descend from its final cleanup pin");
  const phase = await mirror.validatePhasePin({
    pin: parsed.value.finalSha,
    tip: submissionSha,
    issue: order.issue,
    subject: "finalization artifact",
    ref: order.branch
  });
  if (!phase.ok) errors.push(phase.details);
  if (!order.inputs.some((input) => input.commitSha === parsed.value.consensusSha)) errors.push("finalization consensusSha is not the bound consensus pin");
  if (parsed.value.checks.some((check) => check.exitCode !== 0)) errors.push("finalization artifact contains a failed check");
  return errors.length === 0 ? satisfied(order, submissionSha, { productPin: parsed.value.finalSha }) : rejected(order, submissionSha, errors);
};

export const isSatisfied = evaluateEvidence;
