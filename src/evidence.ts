import { addCheckCommands } from "./checkAmendments.js";
import { isCoordinationEvidencePath } from "./changeClassification.js";
import type { CheckProposal, FinalReviewRecord } from "./protocol.js";
import { agentFacingSubject } from "./agentLanguage.js";
import { sha256 } from "./hash.js";
import type { FetchResult } from "./mirror.js";
import {
  BASE_PATH_SEGMENT_PATTERN,
  COORDINATION_ROOT_SEGMENTS,
  FINAL_REVIEW_MAX_FINDINGS,
  finalFixReadyArtifactSchema,
  finalReviewFindingSchema,
  finalReviewRecordSchema,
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
import { isProductWorkStep, type BoundInput, type EvidenceObservation, type InternalOrder } from "./steps.js";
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

/** Split Markdown into lines, marking code fences (delimiters included). */
const scanFences = (raw: string): { line: string; fenced: boolean }[] => {
  let fence: string | undefined;
  return raw.split(/\r?\n/).map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const run = marker?.[1];
    const info = marker?.[2] ?? "";
    // A backtick fence cannot have backticks in its info string. Treating
    // an inline span as a fence would hide the next section heading.
    const opensFence = run !== undefined && !(run.startsWith("`") && info.includes("`"));
    if (fence === undefined && !opensFence) return { line, fenced: false };
    if (fence === undefined) fence = run;
    else if (run?.startsWith(fence) && info.trim() === "") fence = undefined;
    return { line, fenced: true };
  });
};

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
  for (const { line, fenced } of scanFences(raw)) {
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

/** Pilot weights in table order. They express priorities and total 100. */
export const COMPARISON_CRITERIA = [
  { name: "Correctness", weight: 35 },
  { name: "Coverage", weight: 20 },
  { name: "Regression", weight: 15 },
  { name: "Test quality", weight: 15 },
  { name: "Simplicity", weight: 10 },
  { name: "Scope", weight: 5 }
] as const;

const COMPARISON_COLUMNS: readonly string[] = [
  "Agent", "Pin", ...COMPARISON_CRITERIA.map(({ name, weight }) => `${name} ${weight}`), "Earned", "Unknown", "Max", "Critical"
];

export const comparisonRow = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
export const COMPARISON_HEADER = comparisonRow(COMPARISON_COLUMNS);
export const COMPARISON_SEPARATOR = comparisonRow(COMPARISON_COLUMNS.map(() => "---"));

const RATING = /^(?:[0-4]|unknown)$/;
/** Each kind takes exactly these labeled lines. */
const NOTE_LABELS: ReadonlyMap<string, readonly string[]> = new Map([
  ["observed", ["Finding"]], ["risk", ["Finding"]], ["unknown", ["Resolve"]], ["critical", ["Finding", "Repair"]]
]);

type ComparisonNote = {
  agent: string;
  criterion: string;
  kind: string;
  source: string;
  fields: Map<string, string>;
  repeated: boolean;
};

const unquote = (value: string): string => /^`([^`]+)`$/.exec(value.trim())?.[1]?.trim() ?? value.trim();

/** Cells of a Markdown table row, or null. Four leading spaces make a code block, not a row. */
const tableCells = (line: string): string[] | null => {
  const body = /^ {0,3}\|(.*)\|\s*$/.exec(line)?.[1];
  return body === undefined ? null : body.split("|").map((cell) => cell.trim());
};

/** Structure only: reject text a reviewer plainly left unfilled. Reviewers judge whether it persuades. */
const isFilled = (value: string | undefined): value is string => {
  const text = unquote(value ?? "");
  return /[\p{L}\p{N}]/u.test(text) && !/^<[^>]*>$/.test(text) && !/^(?:tbd|todo|n\/?a|none|unknown|yes|no)\.?$/i.test(text);
};

/** Notes keep everything after the first `kind:` literally, so pipes and colons in a source are safe. */
const comparisonNotes = (lines: readonly string[], agents: ReadonlySet<string>): ComparisonNote[] => {
  const notes: ComparisonNote[] = [];
  let current: ComparisonNote | null = null;
  let label: string | null = null;
  for (const line of lines) {
    const matched = /^ {0,3}[-*] +([^/]+?) \/ ([^/]+?) \/ ([^/:]+):(.*)$/.exec(line);
    if (matched !== null) {
      const agent = unquote(matched[1]!);
      const criterion = matched[2]!.trim();
      const kind = matched[3]!.trim();
      // Ordinary bullets may contain slashes; one recognized key makes it a note.
      if (agents.has(agent) || NOTE_LABELS.has(kind) || COMPARISON_CRITERIA.some(({ name }) => name === criterion)) {
        current = { agent, criterion, kind, source: matched[4]!.trim(), fields: new Map(), repeated: false };
        label = null;
        notes.push(current);
        continue;
      }
    }
    if (current === null || !/^\s+\S/.test(line)) {
      current = null;
      continue;
    }
    const field = /^\s+(Finding|Resolve|Repair):(.*)$/.exec(line);
    if (field !== null) {
      label = field[1]!;
      if (current.fields.has(label)) current.repeated = true;
      current.fields.set(label, field[2]!.trim());
    } else if (label !== null) {
      current.fields.set(label, `${current.fields.get(label) ?? ""} ${line.trim()}`.trim());
    }
  }
  return notes;
};

/** Starts with `path:line` or `path:line-line`; extensionless names must look like Makefile or LICENSE. */
const isFileSource = (source: string): boolean => {
  const matched = /^(?:`([^`]+):([1-9]\d*)(?:-([1-9]\d*))?`|([^\s:`]+):([1-9]\d*)(?:-([1-9]\d*))?)(?=$|[\s,;.)])/.exec(source);
  if (matched === null) return false;
  const path = matched[1] ?? matched[4]!;
  const start = Number(matched[2] ?? matched[5]);
  const end = Number(matched[3] ?? matched[6] ?? start);
  return isFilled(path) && !/[<>]/.test(path) && (/[./]/.test(path) || /^(?:[A-Za-z]*file|[A-Z][A-Z_]+)$/.test(path)) && end >= start;
};

const sourceError = (source: string, candidate: BoundInput, results: InternalOrder["candidateResults"] = []): string | null => {
  const text = unquote(source);
  const check = /^(recorded-)?check (.+) exit (-?\d+)$/.exec(text);
  if (check !== null && isFilled(check[2])) {
    const recorded = results
      .filter((entry) => entry.agent === candidate.agent && entry.commitSha === candidate.commitSha)
      .flatMap((entry) => entry.results.filter((result) => result.name === check[2]!.trim()));
    if (recorded.some((result) => result.exitCode === Number(check[3]))) return null;
    if (check[1] !== undefined) return "cites a recorded check that does not match a coordinator result for this pin; cite your own run as `repro <command and observed result>`";
    return recorded.length === 0 ? null : "contradicts the exit code the coordinator recorded for that check at this pin; cite your own run as `repro <command and observed result>`";
  }
  const described = /^(?:requirement|repro) (.+)$/.exec(text)?.[1];
  if (isFilled(described)) return null;
  if (isFileSource(source)) return null;
  return "needs a source: `<file>:<line>`, `requirement <specific criterion>`, `repro <specific reproduction>` or `check <name> exit <code>`";
};

/** Structure, bindings and arithmetic only. Errors never echo submitted text; bound identities are safe. */
const checkComparison = (raw: string, order: InternalOrder): string[] => {
  const errors: string[] = [];
  const lines = scanFences(raw).map(({ line, fenced }) => (fenced ? "" : line));
  const visible = lines.join("\n");
  if (!markdownSection(visible, ["Comparison", "Findings"])) {
    errors.push(
      "comparison is missing a Comparison or Findings section (use a heading line that is exactly `## Comparison` or `## Findings`, with no subtitle on that line)"
    );
  }
  const cited = new Set(visible.match(/\b[0-9a-f]{40}\b/g));
  const uncited = new Set<string>();
  for (const input of order.inputs) {
    if (cited.has(input.commitSha)) continue;
    uncited.add(input.kind === "implementation"
      ? `comparison does not cite implementation pin ${input.commitSha}`
      : `comparison does not cite bound ${input.kind} commit ${input.commitSha}; cite it outside the table`);
  }
  errors.push(...uncited);

  const candidates = order.inputs.filter((input) => input.kind === "implementation");
  const table = lines.map(tableCells);
  const headers = table.flatMap((cells, index) =>
    cells !== null && COMPARISON_CRITERIA.filter(({ name }) =>
      cells.some((cell) => cell.replace(/\s*\(?\d+%?\)?$/, "") === name)).length >= 3 ? [index] : []);
  const start = headers[0];
  if (start === undefined || headers.length !== 1 || comparisonRow(table[start]!) !== COMPARISON_HEADER) {
    errors.push(`comparison needs exactly one rating table, outside code fences, with this header: ${COMPARISON_HEADER}`);
    return errors;
  }
  const separator = table[start + 1];
  if (separator?.length !== COMPARISON_COLUMNS.length || !separator.every((cell) => /^:?-+:?$/.test(cell))) {
    errors.push(`the rating table needs a separator row with ${COMPARISON_COLUMNS.length} cells directly below its header`);
    return errors;
  }
  let end = start + 2;
  while (end < lines.length && /^ {0,3}\|/.test(lines[end]!)) end += 1;
  if (table.some((cells, index) => (index < start || index >= end) && cells?.length === COMPARISON_COLUMNS.length &&
    (/^[0-9a-f]{40}$/.test(unquote(cells[1]!)) || candidates.some((input) => input.agent === unquote(cells[0]!))))) {
    errors.push("the rating table must be contiguous; move every candidate row directly below its header");
  }

  const rows = new Map<BoundInput, readonly string[]>();
  for (let index = start + 2; index < end; index += 1) {
    const cells = table[index];
    const position = `rating table row ${index - start - 1}`;
    if (cells?.length !== COMPARISON_COLUMNS.length) {
      errors.push(`${position} must have ${COMPARISON_COLUMNS.length} cells`);
      continue;
    }
    const candidate = candidates.find((input) => input.agent === unquote(cells[0]!) && input.commitSha === unquote(cells[1]!));
    if (candidate === undefined) errors.push(`${position} does not name a bound implementation's exact agent and full pin`);
    else if (rows.has(candidate)) errors.push(`${position} repeats ${candidate.agent}; assess each implementation once`);
    else rows.set(candidate, cells);
  }

  const notes = comparisonNotes(lines, new Set(candidates.map((input) => input.agent)));
  for (const [index, note] of notes.entries()) {
    const candidate = candidates.find((input) => input.agent === note.agent);
    const labels = NOTE_LABELS.get(note.kind);
    if (candidate === undefined || !COMPARISON_CRITERIA.some(({ name }) => name === note.criterion) || labels === undefined) {
      errors.push(`evidence note ${index + 1} must start with \`- agent / criterion / kind:\` using a bound agent, a table criterion name and one of ${[...NOTE_LABELS.keys()].join(", ")}`);
      continue;
    }
    const key = `${candidate.agent} / ${note.criterion} / ${note.kind}`;
    if (note.kind === "unknown") {
      if (!isFilled(note.source)) errors.push(`${key} must name the missing evidence`);
    } else {
      const error = sourceError(note.source, candidate, order.candidateResults);
      if (error !== null) errors.push(`${key} ${error}`);
    }
    for (const required of labels) {
      if (!isFilled(note.fields.get(required))) errors.push(`${key} needs a completed, indented \`${required}:\` line directly below it`);
    }
    for (const extra of note.fields.keys()) {
      if (!labels.includes(extra)) errors.push(`${key} does not take a \`${extra}:\` line`);
    }
    if (note.repeated) errors.push(`${key} repeats a labeled line; use one of each per note`);
  }

  for (const candidate of candidates) {
    const cells = rows.get(candidate);
    if (cells === undefined) {
      errors.push(`the rating table has no row for ${candidate.agent} at ${candidate.commitSha}`);
      continue;
    }
    const own = notes.filter((note) => note.agent === candidate.agent);
    if (own.length === 0) errors.push(`${candidate.agent} needs at least one evidence note`);
    let quarters = 0;
    let unknown = 0;
    let rated = true;
    const deducted = new Set<string>();
    for (const [index, { name, weight }] of COMPARISON_CRITERIA.entries()) {
      const rating = cells[index + 2]!;
      const kinds = own.filter((note) => note.criterion === name).map((note) => note.kind);
      const key = `${candidate.agent} / ${name}`;
      if (!RATING.test(rating)) {
        errors.push(`${key} must be 0, 1, 2, 3, 4 or unknown`);
        rated = false;
        continue;
      }
      if (rating === "unknown") {
        unknown += weight;
        if (!kinds.includes("unknown")) errors.push(`${key} is unknown and needs an unknown note`);
        if (kinds.some((kind) => kind !== "unknown")) errors.push(`${key} is unknown and takes only unknown notes`);
        continue;
      }
      quarters += weight * Number(rating);
      if (kinds.includes("unknown")) errors.push(`${key} has an unknown note but a numeric rating`);
      if (rating === "4") continue;
      deducted.add(name);
      if (rating === "0" && !kinds.some((kind) => kind === "observed" || kind === "critical")) {
        errors.push(`${key} is 0 and needs an observed or critical note`);
      } else if (!kinds.some((kind) => kind !== "unknown")) {
        errors.push(`${key} is below 4 and needs an observed, risk or critical note`);
      }
    }
    if (rated) {
      const totals = { Earned: quarters / 4, Unknown: unknown, Max: quarters / 4 + unknown };
      for (const [column, expected] of Object.entries(totals)) {
        const cell = cells[COMPARISON_COLUMNS.indexOf(column)]!;
        if (!/^\d{1,3}(?:\.\d{1,2}0*)?$/.test(cell) || Number(cell) !== expected) {
          errors.push(`${candidate.agent} / ${column} must be ${expected}`);
        }
      }
    }
    const critical = new Set(own.filter((note) => note.kind === "critical").map((note) => note.criterion));
    const cell = cells[COMPARISON_COLUMNS.indexOf("Critical")]!;
    const flagged = cell === "none" ? [] : cell.split(",").map((name) => name.trim());
    if (new Set(flagged).size !== flagged.length || flagged.length !== critical.size || flagged.some((name) => !critical.has(name))) {
      errors.push(`${candidate.agent} / Critical must be none or a comma-separated list of exactly the criteria with critical notes`);
    }
    for (const { name } of COMPARISON_CRITERIA) {
      if (rated && critical.has(name) && !deducted.has(name)) {
        errors.push(`${candidate.agent} / ${name} has a critical note and needs a numeric rating below 4`);
      }
    }
  }
  return errors;
};

export const FINAL_REVIEW_OUTCOMES = { blocked: "blockers found", clear: "no blockers" } as const;
const REVIEW_HEADER_LABELS = ["Action", "Round", "Input set hash", "Reviewed commit"] as const;
const FINDING_LABELS = ["Severity", "Location", "Rule", "Failure"] as const;

/** `Label: value`, optionally as a list item, for one of the expected labels. */
const labeledLine = (line: string, labels: readonly string[]): { label: string; value: string } | null => {
  const matched = /^ {0,3}(?:[-*][ \t]+)?([A-Za-z][A-Za-z ]*):(?:[ \t]+(.*))?$/.exec(line);
  const label = labels.find((name) => name.toLowerCase() === matched?.[1]?.trim().toLowerCase());
  return label === undefined ? null : { label, value: (matched?.[2] ?? "").trim() };
};

/**
 * Parse one final review completely. The author answers findings by ID and coord
 * republishes them, so text this cannot place is an error rather than ignored.
 */
export const parseFinalReview = (
  raw: string, order: Pick<InternalOrder, "actionId" | "round" | "inputs">
): { record: FinalReviewRecord | null; errors: string[] } => {
  const errors: string[] = [];
  const header = new Map<string, string>();
  const entries: { id: string; fields: Map<string, string[]>; labels: string[] }[] = [];
  const verdict: string[] = [];
  const headings: string[] = [];
  let section: "header" | "findings" | "verdict" | "other" = "header";
  let explicitNone = false;
  let titled = false;
  let field: string[] | null = null;
  for (const { line, fenced } of scanFences(raw)) {
    const heading = fenced ? null : /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    const depth = heading?.[1]?.length ?? 0;
    const title = heading?.[2]?.trim() ?? "";
    if (depth === 1 && section === "header" && !titled && header.size === 0) { titled = true; continue; }
    if (depth === 1 || depth === 2) {
      field = null;
      headings.push(title);
      section = title === "Findings" ? "findings" : title === "Verdict" ? "verdict" : "other";
      if (section === "other") errors.push(`unexpected heading ${title}; use only ## Findings and ## Verdict`);
      continue;
    }
    if (section === "verdict") { verdict.push(line); continue; }
    if (section === "other") continue;
    if (section === "header") {
      if (line.trim() === "") continue;
      const labeled = fenced ? null : labeledLine(line, REVIEW_HEADER_LABELS);
      if (labeled === null) errors.push(`unrecognized text before ## Findings: ${line.trim().slice(0, 80)}`);
      else if (header.has(labeled.label)) errors.push(`${labeled.label} appears more than once`);
      else header.set(labeled.label, unquote(labeled.value));
      continue;
    }
    if (depth === 3) {
      entries.push({ id: unquote(title), fields: new Map(), labels: [] });
      field = null;
      continue;
    }
    const entry = entries.at(-1);
    const labeled = fenced || entry === undefined ? null : labeledLine(line, FINDING_LABELS);
    if (labeled !== null && entry !== undefined) {
      entry.labels.push(labeled.label);
      field = [labeled.value];
      entry.fields.set(labeled.label, field);
    } else if (field !== null) field.push(line);
    else if (line.trim() === "") continue;
    else if (entry === undefined && !fenced && !explicitNone && /^none\.?$/i.test(line.trim())) explicitNone = true;
    else errors.push(`unrecognized text in ## Findings: ${line.trim().slice(0, 80)}`);
  }
  if (headings.join("\0") !== "Findings\0Verdict") errors.push("the review needs exactly one ## Findings and then one ## Verdict section");

  const target = order.inputs.find((input) => input.kind === "review-target")?.commitSha ?? "";
  const expected: Record<(typeof REVIEW_HEADER_LABELS)[number], string> = {
    Action: order.actionId, Round: String(order.round ?? 1),
    "Input set hash": computeInputSetHash(order.inputs), "Reviewed commit": target
  };
  for (const label of REVIEW_HEADER_LABELS) {
    if (header.get(label) !== expected[label]) errors.push(`${label} must be ${expected[label]}`);
  }

  if (explicitNone && entries.length > 0) errors.push("## Findings says None but also lists findings");
  if (!explicitNone && entries.length === 0) errors.push("## Findings must list each finding or say None");
  if (entries.length > FINAL_REVIEW_MAX_FINDINGS) errors.push(`list at most ${FINAL_REVIEW_MAX_FINDINGS} findings`);
  const findings = entries.flatMap(({ id, fields, labels }) => {
    if (labels.join("\0") !== FINDING_LABELS.join("\0")) {
      errors.push(`finding ${id}: give ${FINDING_LABELS.join(", ")} once each, in that order`);
      return [];
    }
    const text = (label: (typeof FINDING_LABELS)[number]): string => fields.get(label)!.join("\n").trim();
    for (const label of ["Rule", "Failure"] as const) {
      if (!isFilled(text(label))) errors.push(`finding ${id}: ${label} needs a concrete explanation`);
    }
    const location = /^(.+):([1-9]\d*)$/.exec(unquote(text("Location")));
    const parsed = finalReviewFindingSchema.safeParse({
      id, severity: unquote(text("Severity")).toLowerCase(), path: location?.[1] ?? "", line: Number(location?.[2] ?? 0),
      rule: text("Rule"), failure: text("Failure")
    });
    if (parsed.success) return [parsed.data];
    errors.push(...parsed.error.issues.map((issue) => {
      const name = String(issue.path[0] ?? "");
      return `finding ${id}: ${name === "path" || name === "line" ? "Location must be <repository-path>:<line>"
        : name === "severity" ? "Severity must be blocking or minor" : `${name} ${issue.message}`}`;
    }));
    return [];
  });

  const first = verdict.findIndex((line) => line.trim() !== "");
  const labeledOutcome = first < 0 ? null : labeledLine(verdict[first]!, ["Outcome"]);
  const outcome = labeledOutcome === null ? null : unquote(labeledOutcome.value.replace(/\.$/, "")).toLowerCase();
  const reason = verdict.slice(first + 1).join("\n").trim();
  const blocked = findings.some((finding) => finding.severity === "blocking");
  if (outcome !== FINAL_REVIEW_OUTCOMES.blocked && outcome !== FINAL_REVIEW_OUTCOMES.clear) {
    errors.push(`## Verdict must start with "Outcome: ${FINAL_REVIEW_OUTCOMES.blocked}" or "Outcome: ${FINAL_REVIEW_OUTCOMES.clear}"`);
  } else if (errors.length === 0 && (outcome === FINAL_REVIEW_OUTCOMES.blocked) !== blocked) {
    errors.push("the verdict contradicts the findings: any blocking finding means blockers were found");
  }
  if (!isFilled(reason)) errors.push("## Verdict needs a short explanation after its outcome");
  const record = finalReviewRecordSchema.safeParse({
    actionId: order.actionId, inputSetHash: expected["Input set hash"], reviewedSha: target, verdict: reason, findings
  });
  if (!record.success) {
    for (const issue of record.error.issues) errors.push(`review ${issue.path.join(".")}: ${issue.message}`);
  }
  return errors.length > 0 || !record.success ? { record: null, errors: [...new Set(errors)] } : { record: record.data, errors: [] };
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
    "productPin" | "disposition" | "approvedPaths" | "choice" | "checkResults" | "checkProposal" | "finalReview" | "finalFix"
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
  const blob = order.stepId === "R6.final-review" || order.stepId === "R6.final-fix"
    ? await mirror.readBlob(submissionSha, requiredPath, { regularFileOnly: true }) : await mirror.readBlob(submissionSha, requiredPath);
  assertAuthority();
  if (blob === null) return rejected(order, submissionSha, [`required artifact ${requiredPath} is missing`]);

  if (isProductWorkStep(order.stepId)) {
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
  if (order.evidenceId === "final-review-published") {
    const { record, errors } = parseFinalReview(blob, order);
    return record === null ? rejected(order, submissionSha, errors) : satisfied(order, submissionSha, { finalReview: record });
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

  if (order.evidenceId === "revision-pinned" || order.evidenceId === "final-fix-pinned") {
    // One product line from one authorized parent: a final fix is a revision
    // that also answers every finding of the review it is bound to.
    const fix = order.evidenceId === "final-fix-pinned" ? parseJsonWithSchema(blob, finalFixReadyArtifactSchema) : null;
    if (fix?.ok === false) return rejected(order, submissionSha, [`invalid final-fix-ready artifact: ${fix.error}`]);
    const answer = fix?.ok === true ? fix.value : null;
    const parsed = answer !== null ? { ok: true as const, value: answer } : parseJsonWithSchema(blob, revisionReadyArtifactSchema);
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
      if (answer !== null) {
        const productChanged = changed.some((path) => !isCurrentIssueCoordinationPath(path, order.issue));
        const claimsFix = answer.dispositions.some((entry) => entry.disposition === "fixed");
        if (claimsFix && !productChanged) errors.push("a finding is marked fixed but the product has not changed since the reviewed commit");
        if (!claimsFix && answer.revisedBranchHead !== inputPin) {
          errors.push(`every finding is rejected, so revisedBranchHead must stay at the reviewed commit ${inputPin}`);
        }
      }
    }
    if (answer !== null) {
      const review = order.inputs.filter((input) => input.kind === "final-review");
      if (answer.actionId !== order.actionId) errors.push("final fix actionId does not match the current action");
      if (review.length !== 1 || answer.reviewSubmissionSha !== review[0]?.commitSha) errors.push("final fix must cite the bound review's submission commit");
      const expectedIds = new Set((order.reviewFindings ?? []).map((finding) => finding.id));
      const answered = new Set(answer.dispositions.map((entry) => entry.id));
      const missing = [...expectedIds].filter((id) => !answered.has(id));
      const extra = [...answered].filter((id) => !expectedIds.has(id));
      if (missing.length > 0) errors.push(`answer every finding; missing: ${missing.join(", ")}`);
      if (extra.length > 0) errors.push(`the bound review has no finding named: ${extra.join(", ")}`);
      for (const entry of answer.dispositions) {
        if (!isFilled(entry.explanation)) errors.push(`finding ${entry.id} needs a concrete explanation`);
      }
    }
    return errors.length === 0
      ? satisfied(order, submissionSha, { productPin: parsed.value.revisedBranchHead, checkProposal: parsed.value.checkProposal,
        ...(answer === null ? {} : { finalFix: { actionId: answer.actionId, inputSetHash: answer.inputSetHash,
          reviewSubmissionSha: answer.reviewSubmissionSha, parentSha: inputPin!, dispositions: answer.dispositions } }) })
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
  if (order.inputs.find((input) => input.kind === "consensus")?.commitSha !== parsed.value.consensusSha) errors.push("finalization consensusSha is not the bound consensus pin");
  if (parsed.value.checks.some((check) => check.exitCode !== 0)) errors.push("finalization artifact contains a failed check");
  return errors.length === 0 ? satisfied(order, submissionSha, { productPin: parsed.value.finalSha }) : rejected(order, submissionSha, errors);
};

export const isSatisfied = evaluateEvidence;
