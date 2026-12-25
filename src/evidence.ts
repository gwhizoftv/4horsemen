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

/** Scan Markdown lines once, marking fenced backtick/tilde code blocks. */
const scanMarkdownLines = (raw: string): { line: string; fenced: boolean }[] => {
  const scanned: { line: string; fenced: boolean }[] = [];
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
      scanned.push({ line, fenced: true });
      continue;
    }
    scanned.push({ line, fenced: false });
  }
  return scanned;
};

/** Mask fenced lines with blank lines so line numbers stay intact without exposing fenced examples. */
const visibleMarkdownLines = (raw: string): string[] =>
  scanMarkdownLines(raw).map(({ line, fenced }) => (fenced ? "" : line));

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
  for (const { line, fenced } of scanMarkdownLines(raw)) {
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

export type ComparisonCriterion = {
  readonly name: string;
  readonly weight: number;
  readonly question: string;
};

export const COMPARISON_CRITERIA: readonly ComparisonCriterion[] = [
  {
    name: "Correctness",
    weight: 35,
    question: "Does the behavior work for realistic inputs, boundaries and failure modes?"
  },
  {
    name: "Coverage",
    weight: 20,
    question: "Which explicit issue and approved-plan requirements are delivered, partial or missing?"
  },
  {
    name: "Regression",
    weight: 15,
    question: "What concrete interaction threatens existing behavior, interfaces, environments or recovery? Higher means safer."
  },
  {
    name: "Test quality",
    weight: 15,
    question: "Would the tests catch the original failure and meaningful regressions at the real boundary?"
  },
  {
    name: "Simplicity",
    weight: 10,
    question: "Is the change maintainable, reusing working mechanisms without unnecessary complexity, dependencies or duplication?"
  },
  {
    name: "Scope",
    weight: 5,
    question: "Does it stay focused within the approved work without rewarding omissions?"
  }
] as const;

export const COMPARISON_TABLE_COLUMNS: readonly string[] = [
  "Agent",
  "Pin",
  ...COMPARISON_CRITERIA.map((criterion) => `${criterion.name} ${criterion.weight}`),
  "Earned",
  "Unknown",
  "Max",
  "Critical"
];

export const COMPARISON_TABLE_HEADER = `| ${COMPARISON_TABLE_COLUMNS.join(" | ")} |`;
export const COMPARISON_TABLE_SEPARATOR = `| ${COMPARISON_TABLE_COLUMNS.map(() => "---").join(" | ")} |`;

const COMPARISON_CRITERION_NAMES: ReadonlySet<string> = new Set(COMPARISON_CRITERIA.map((criterion) => criterion.name));
const RUBRIC_HEADER_KEYWORDS = [
  "correctness",
  "coverage",
  "regression",
  "test quality",
  "simplicity",
  "scope",
  "earned",
  "unknown",
  "critical"
] as const;
const PLACEHOLDER_VALUE = /^(?:tbd|todo|n\/a|na|none|yes|no|-+|\?+|\.{2,}|<[^>\n]+>)$/i;

const isBlankOrPlaceholder = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed === "" || PLACEHOLDER_VALUE.test(trimmed);
};

const parseTableRow = (line: string): string[] | null => {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const body = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return body.split("|").map((cell) => cell.trim());
};

const isSeparatorRow = (cells: readonly string[] | null, expectedLength: number): boolean =>
  cells !== null && cells.length === expectedLength && cells.every((cell) => /^:?-{1,}:?$/.test(cell));

const isExactRubricHeader = (header: readonly string[]): boolean =>
  header.length === COMPARISON_TABLE_COLUMNS.length &&
  header.every((cell, index) => cell === COMPARISON_TABLE_COLUMNS[index]);

const isRubricLikeHeader = (header: readonly string[]): boolean => {
  if (isExactRubricHeader(header)) return true;
  const normalized = header.map((cell) => cell.toLowerCase());
  if (normalized.includes("agent") && normalized.includes("pin")) return true;
  let matches = 0;
  for (const keyword of RUBRIC_HEADER_KEYWORDS) {
    if (normalized.some((cell) => cell === keyword || cell.startsWith(`${keyword} `))) matches += 1;
  }
  return matches >= 3;
};

/** Parse a plain unsigned decimal into exact integer quarter-points (multiples of 0.25). */
const parseExactQuarterPoints = (raw: string): number | null => {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (match === null) return null;
  const whole = Number.parseInt(match[1]!, 10);
  const fracTrimmed = (match[2] ?? "").replace(/0+$/, "");
  if (fracTrimmed.length > 2) return null;
  const hundredths = whole * 100 + Number.parseInt(fracTrimmed.padEnd(2, "0"), 10);
  if (hundredths % 25 !== 0) return null;
  return hundredths / 25;
};

const formatQuarterPoints = (quarters: number): string => {
  const whole = Math.floor(quarters / 4);
  const remainder = quarters % 4;
  if (remainder === 0) return String(whole);
  if (remainder === 2) return `${whole}.5`;
  return `${whole}.${remainder === 1 ? "25" : "75"}`;
};

const isValidEvidencePath = (path: string): boolean => {
  if (path.includes(" ") || path.startsWith("/") || path.endsWith("/") || path.includes("//")) return false;
  const segments = path.split("/");
  if (!segments.every(isProductPathSegment)) return false;
  if (segments.length >= 2) {
    return !(segments[0] ?? "").startsWith("$") && !segments.some((segment) => segment.includes("$("));
  }
  return BASE_PATH_SEGMENT_PATTERN.test(path) && path.includes(".");
};

const isValidFileLineSource = (raw: string): boolean => {
  const cleaned = raw.trim().replace(/^`([^`]+)`$/, "$1");
  const match = /^(.+?)(?::([1-9]\d*)(?:-([1-9]\d*))?|#L([1-9]\d*)(?:-L?([1-9]\d*))?)$/.exec(cleaned);
  if (match === null) return false;
  const path = match[1] ?? "";
  const start = Number.parseInt(match[2] ?? match[4] ?? "0", 10);
  const endRaw = match[3] ?? match[5];
  if (endRaw !== undefined && Number.parseInt(endRaw, 10) < start) return false;
  return isValidEvidencePath(path);
};

const findRecordedCheck = (
  candidateResults: InternalOrder["candidateResults"],
  agent: string,
  pin: string,
  name: string
) => {
  const entry = candidateResults?.find((candidate) => candidate.agent === agent && candidate.commitSha === pin);
  return entry?.results.find((result) => result.name === name);
};

type ParsedComparisonRow = {
  agent: string;
  pin: string;
  ratings: readonly (number | "unknown" | undefined)[];
  criticalCriteria: ReadonlySet<string>;
};

type ParsedEvidenceNote = {
  lineNumber: number;
  agent: string;
  criterion: string;
  kind: "observed" | "risk" | "unknown" | "critical";
  source: string;
  finding?: string;
  resolve?: string;
  repair?: string;
};

const checkComparison = (raw: string, order: InternalOrder): string[] => {
  const visibleLines = visibleMarkdownLines(raw);
  const visibleText = visibleLines.join("\n");
  const errors: string[] = [];

  if (!markdownSection(visibleText, ["Comparison", "Findings"])) {
    errors.push(
      "comparison is missing a Comparison or Findings section (use a heading line that is exactly `## Comparison` or `## Findings`, with no subtitle on that line)"
    );
  }

  const checkedCitations = new Set<string>();
  for (const input of order.inputs) {
    const key = `${input.kind}\0${input.commitSha}`;
    if (checkedCitations.has(key)) continue;
    checkedCitations.add(key);
    if (!visibleText.includes(input.commitSha)) {
      errors.push(
        input.kind === "implementation"
          ? `comparison does not cite implementation pin ${input.commitSha}`
          : `comparison does not cite bound ${input.kind} document ${input.commitSha} outside the rubric table`
      );
    }
  }

  const candidates = order.inputs.filter((input) => input.kind === "implementation");
  const expectedByAgent = new Map(candidates.map((input) => [input.agent, input.commitSha]));

  type ExtractedTable = {
    startIndex: number;
    endIndex: number;
    header: string[];
    rows: { lineNumber: number; cells: string[] }[];
  };
  const rubricTables: ExtractedTable[] = [];
  for (let index = 0; index < visibleLines.length; index += 1) {
    const header = parseTableRow(visibleLines[index]!);
    if (header === null || index + 1 >= visibleLines.length) continue;
    const separator = parseTableRow(visibleLines[index + 1]!);
    if (!isSeparatorRow(separator, header.length)) continue;
    const rows: { lineNumber: number; cells: string[] }[] = [];
    let cursor = index + 2;
    while (cursor < visibleLines.length) {
      const line = visibleLines[cursor]!;
      if (line.trim() === "" || /^\s*(?:[-*+]\s|#{1,6}(?:\s|$))/.test(line)) break;
      const cells = parseTableRow(line);
      if (cells === null) break;
      rows.push({ lineNumber: cursor + 1, cells });
      cursor += 1;
    }
    if (isRubricLikeHeader(header)) {
      rubricTables.push({ startIndex: index, endIndex: cursor - 1, header, rows });
    }
    index = cursor - 1;
  }

  if (rubricTables.length === 0) {
    errors.push("comparison is missing the required rubric table");
    return errors;
  }
  if (rubricTables.length > 1) {
    errors.push("comparison must contain exactly one rubric table");
    return errors;
  }

  const table = rubricTables[0]!;
  if (!isExactRubricHeader(table.header)) {
    errors.push(`rubric table header must be exactly: ${COMPARISON_TABLE_HEADER}`);
    return errors;
  }

  const parsedRows = new Map<string, ParsedComparisonRow>();
  for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex += 1) {
    const row = table.rows[rowIndex]!;
    if (row.cells.length !== COMPARISON_TABLE_COLUMNS.length) {
      errors.push(
        `rubric row ${rowIndex + 1} has ${row.cells.length} cells, expected ${COMPARISON_TABLE_COLUMNS.length}`
      );
      continue;
    }
    const agent = row.cells[0]!.replace(/^`([^`]+)`$/, "$1").trim();
    const pin = row.cells[1]!.replace(/^`([^`]+)`$/, "$1").trim();
    const expectedPin = expectedByAgent.get(agent);
    if (expectedPin === undefined) {
      errors.push(`rubric row ${rowIndex + 1} names an unbound candidate`);
      continue;
    }
    if (parsedRows.has(agent)) {
      errors.push(`rubric duplicates candidate ${agent}`);
      continue;
    }
    if (pin !== expectedPin) {
      errors.push(`rubric row for ${agent} must cite pin ${expectedPin}`);
    }

    const ratings: (number | "unknown" | undefined)[] = [];
    let hasInvalidRating = false;
    for (let index = 0; index < COMPARISON_CRITERIA.length; index += 1) {
      const criterion = COMPARISON_CRITERIA[index]!;
      const cell = row.cells[index + 2]!;
      if (cell === "unknown") {
        ratings.push("unknown");
      } else if (/^[0-4]$/.test(cell)) {
        ratings.push(Number.parseInt(cell, 10));
      } else {
        ratings.push(undefined);
        hasInvalidRating = true;
        errors.push(
          `rubric rating for ${agent} ${criterion.name} must be 0, 1, 2, 3, 4, or unknown`
        );
      }
    }

    if (!hasInvalidRating) {
      let earnedQuarters = 0;
      let unknownWeight = 0;
      for (let index = 0; index < COMPARISON_CRITERIA.length; index += 1) {
        const criterion = COMPARISON_CRITERIA[index]!;
        const rating = ratings[index]!;
        if (rating === "unknown") unknownWeight += criterion.weight;
        else if (rating !== undefined) earnedQuarters += criterion.weight * rating;
      }
      const maxQuarters = earnedQuarters + unknownWeight * 4;
      const reportedEarned = parseExactQuarterPoints(row.cells[8]!);
      const reportedUnknown = parseExactQuarterPoints(row.cells[9]!);
      const reportedMax = parseExactQuarterPoints(row.cells[10]!);
      if (reportedEarned !== earnedQuarters) {
        errors.push(`rubric Earned for ${agent} must be ${formatQuarterPoints(earnedQuarters)}`);
      }
      if (reportedUnknown !== unknownWeight * 4) {
        errors.push(`rubric Unknown for ${agent} must be ${unknownWeight}`);
      }
      if (reportedMax !== maxQuarters) {
        errors.push(`rubric Max for ${agent} must be ${formatQuarterPoints(maxQuarters)}`);
      }
    }

    const criticalCell = row.cells[11]!;
    const criticalCriteria = new Set<string>();
    if (criticalCell !== "none") {
      const parts = criticalCell.split(",").map((part) => part.trim());
      if (parts.length === 0 || parts.some((part) => part === "")) {
        errors.push(`rubric Critical for ${agent} must be none or a comma-separated list of criterion names`);
      } else {
        for (const part of parts) {
          if (!COMPARISON_CRITERION_NAMES.has(part)) {
            errors.push(`rubric Critical for ${agent} contains an unknown criterion name`);
            continue;
          }
          if (criticalCriteria.has(part)) {
            errors.push(`rubric Critical for ${agent} duplicates ${part}`);
            continue;
          }
          const criterionIndex = COMPARISON_CRITERIA.findIndex((criterion) => criterion.name === part);
          const rating = ratings[criterionIndex];
          if (!hasInvalidRating && (rating === "unknown" || rating === undefined || rating >= 4)) {
            errors.push(`rubric Critical for ${agent} names ${part}, which must have a deducted numeric rating below 4`);
          }
          criticalCriteria.add(part);
        }
      }
    }

    parsedRows.set(agent, { agent, pin: expectedPin, ratings, criticalCriteria });
  }

  for (const candidate of candidates) {
    if (!parsedRows.has(candidate.agent)) {
      errors.push(`rubric is missing candidate row for ${candidate.agent} (${candidate.commitSha})`);
    }
  }

  // Parse keyed evidence notes anywhere in visible text outside the rubric table.
  const notes: ParsedEvidenceNote[] = [];
  for (let index = 0; index < visibleLines.length; index += 1) {
    if (index >= table.startIndex && index <= table.endIndex) continue;
    const line = visibleLines[index]!;
    const missingColon = /^- ([^/:\n]+?)\s*\/\s*([^/:\n]+?)\s*\/\s*(observed|risk|unknown|critical)\s*$/.exec(line);
    if (missingColon !== null) {
      errors.push(`evidence note on line ${index + 1} is missing ':' and source`);
      continue;
    }
    const header = /^- ([^/:\n]+?)\s*\/\s*([^/:\n]+?)\s*\/\s*([^/:\n]+?):(.*)$/.exec(line);
    if (header === null) continue;

    const lineNumber = index + 1;
    const agent = header[1]!.trim();
    const criterion = header[2]!.trim();
    const kind = header[3]!.trim();
    const source = header[4]!.trim();

    let finding: string | undefined;
    let resolve: string | undefined;
    let repair: string | undefined;
    let activeField: "finding" | "resolve" | "repair" | null = null;
    let cursor = index + 1;
    while (cursor < visibleLines.length) {
      const next = visibleLines[cursor]!;
      if (next.trim() === "" || !/^(?: {2,}|\t)/.test(next)) break;
      const trimmed = next.trim();
      const labeled = /^([A-Za-z]+):(.*)$/.exec(trimmed);
      if (labeled !== null) {
        const label = labeled[1]!;
        const value = labeled[2]!.trim();
        if (label === "Finding") {
          if (finding !== undefined) errors.push(`evidence note on line ${lineNumber} duplicates Finding:`);
          finding = value;
          activeField = "finding";
        } else if (label === "Resolve") {
          if (resolve !== undefined) errors.push(`evidence note on line ${lineNumber} duplicates Resolve:`);
          resolve = value;
          activeField = "resolve";
        } else if (label === "Repair") {
          if (repair !== undefined) errors.push(`evidence note on line ${lineNumber} duplicates Repair:`);
          repair = value;
          activeField = "repair";
        } else {
          errors.push(`evidence note on line ${cursor + 1} uses an unrecognized label; expected Finding:, Resolve:, or Repair:`);
          activeField = null;
        }
      } else if (activeField === "finding") {
        finding = `${finding ?? ""} ${trimmed}`.trim();
      } else if (activeField === "resolve") {
        resolve = `${resolve ?? ""} ${trimmed}`.trim();
      } else if (activeField === "repair") {
        repair = `${repair ?? ""} ${trimmed}`.trim();
      } else {
        errors.push(`evidence note on line ${cursor + 1} must begin with Finding:, Resolve:, or Repair:`);
      }
      cursor += 1;
    }
    index = cursor - 1;

    const validAgent = expectedByAgent.has(agent);
    const validCriterion = COMPARISON_CRITERION_NAMES.has(criterion);
    const validKind = kind === "observed" || kind === "risk" || kind === "unknown" || kind === "critical";
    if (!validAgent) errors.push(`evidence note on line ${lineNumber} names an unbound candidate`);
    if (!validCriterion) errors.push(`evidence note on line ${lineNumber} names an unknown criterion`);
    if (!validKind) {
      errors.push(`evidence note on line ${lineNumber} has an invalid kind; expected observed, risk, unknown, or critical`);
    }
    if (!validAgent || !validCriterion || !validKind) continue;

    const note: ParsedEvidenceNote = { lineNumber, agent, criterion, kind, source, finding, resolve, repair };
    const row = parsedRows.get(agent);
    const criterionIndex = COMPARISON_CRITERIA.findIndex((item) => item.name === criterion);
    const rating = row?.ratings[criterionIndex];

    if (kind === "unknown") {
      if (isBlankOrPlaceholder(source)) {
        errors.push(`unknown evidence note for ${agent} ${criterion} must name the missing evidence`);
      }
      if (resolve === undefined || isBlankOrPlaceholder(resolve)) {
        errors.push(`unknown evidence note for ${agent} ${criterion} requires a nonblank Resolve: line`);
      }
      if (repair !== undefined) {
        errors.push(`unknown evidence note for ${agent} ${criterion} must not include Repair:`);
      }
      if (rating !== undefined && rating !== "unknown") {
        errors.push(`evidence note for ${agent} ${criterion} uses unknown, but the table rating is numeric`);
      }
    } else {
      if (finding === undefined || isBlankOrPlaceholder(finding)) {
        errors.push(`evidence note for ${agent} ${criterion} requires a nonblank Finding: line`);
      }
      if (resolve !== undefined) {
        errors.push(`evidence note for ${agent} ${criterion} must not include Resolve: unless kind is unknown`);
      }
      if (kind === "critical") {
        if (repair === undefined || isBlankOrPlaceholder(repair)) {
          errors.push(`critical evidence note for ${agent} ${criterion} requires a nonblank Repair: line`);
        }
        if (row !== undefined && !row.criticalCriteria.has(criterion)) {
          errors.push(`critical evidence note for ${agent} ${criterion} must be listed in the Critical table column`);
        }
      }
      if (rating === "unknown") {
        errors.push(`evidence note for ${agent} ${criterion} cannot use ${kind} when the table rating is unknown`);
      }

      // Validate concrete source for observed, risk, and critical notes.
      const reqMatch = /^requirement\s+(.+)$/i.exec(source);
      const reproMatch = /^repro\s+(.+)$/i.exec(source);
      const recordedCheckMatch = /^recorded-check\s+(.+?)\s+exit\s+(-?\d+)$/i.exec(source);
      const checkMatch = /^check\s+(.+?)\s+exit\s+(-?\d+)$/i.exec(source);
      const pin = expectedByAgent.get(agent)!;
      if (isValidFileLineSource(source)) {
        // Valid file:line or file#Lline reference.
      } else if (reqMatch !== null) {
        if (isBlankOrPlaceholder(reqMatch[1]!)) {
          errors.push(`evidence note for ${agent} ${criterion} must name a specific requirement`);
        }
      } else if (reproMatch !== null) {
        if (isBlankOrPlaceholder(reproMatch[1]!)) {
          errors.push(`evidence note for ${agent} ${criterion} must describe a specific reproduction`);
        }
      } else if (recordedCheckMatch !== null) {
        const name = recordedCheckMatch[1]!.trim();
        const exitCode = Number.parseInt(recordedCheckMatch[2]!, 10);
        if (isBlankOrPlaceholder(name)) {
          errors.push(`evidence note for ${agent} ${criterion} must name a recorded check`);
        } else {
          const recorded = findRecordedCheck(order.candidateResults, agent, pin, name);
          if (recorded === undefined) {
            errors.push(`evidence note for ${agent} ${criterion} cites an unrecorded coordinator check`);
          } else if (recorded.exitCode !== exitCode) {
            errors.push(
              `evidence note for ${agent} ${criterion} contradicts recorded check exit ${recorded.exitCode}`
            );
          }
        }
      } else if (checkMatch !== null) {
        const name = checkMatch[1]!.trim();
        const exitCode = Number.parseInt(checkMatch[2]!, 10);
        if (isBlankOrPlaceholder(name)) {
          errors.push(`evidence note for ${agent} ${criterion} must name a check`);
        } else {
          const recorded = findRecordedCheck(order.candidateResults, agent, pin, name);
          if (recorded !== undefined && recorded.exitCode !== exitCode) {
            errors.push(
              `evidence note for ${agent} ${criterion} contradicts recorded check exit ${recorded.exitCode}`
            );
          }
        }
      } else {
        errors.push(
          `evidence note for ${agent} ${criterion} has an invalid source; expected file:line, requirement, repro, check, or recorded-check`
        );
      }
    }
    notes.push(note);
  }

  for (const row of parsedRows.values()) {
    const rowNotes = notes.filter((note) => note.agent === row.agent);
    if (rowNotes.length === 0) {
      errors.push(`comparison is missing an evidence note for ${row.agent}`);
    }
    for (let index = 0; index < COMPARISON_CRITERIA.length; index += 1) {
      const criterion = COMPARISON_CRITERIA[index]!;
      const rating = row.ratings[index];
      if (rating === undefined) continue;
      const matching = rowNotes.filter((note) => note.criterion === criterion.name);
      if (rating === "unknown") {
        if (!matching.some((note) => note.kind === "unknown")) {
          errors.push(`comparison is missing an unknown evidence note for ${row.agent} ${criterion.name}`);
        }
      } else {
        if (rating < 4 && matching.length === 0) {
          errors.push(
            `comparison is missing an evidence note for ${row.agent} ${criterion.name} (rating ${rating})`
          );
        }
        if (rating === 0 && !matching.some((note) => note.kind === "observed" || note.kind === "critical")) {
          errors.push(
            `comparison rating 0 for ${row.agent} ${criterion.name} requires an observed or critical evidence note`
          );
        }
      }
    }
    for (const criticalName of row.criticalCriteria) {
      if (!rowNotes.some((note) => note.criterion === criticalName && note.kind === "critical")) {
        errors.push(`rubric Critical flag for ${row.agent} ${criticalName} is missing a critical evidence note`);
      }
    }
  }

  return errors;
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
