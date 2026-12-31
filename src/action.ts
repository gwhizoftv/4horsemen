import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readSync, readFileSync, renameSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { renderAgentsProtocolBlock } from "./agentsProtocol.js";
import { coordCliEntry } from "./githubAuth.js";
import { dirname, isAbsolute, relative } from "node:path";
import { assertNoSymlink, containedPath, readyReceiptPath } from "./paths.js";
import { actionIdSchema, gitShaSchema, issueCoordinationPaths, repositoryPathSchema } from "./protocol.js";
import { shellQuote } from "./agentHookSync.js";
import { isProductWorkStep, type ChangeScopeEntry, type InternalOrder, type MaterializedInputs } from "./steps.js";

export type PublicGitAction = {
  actionId: string;
  agent: string;
  requiredPath: string;
  body: string;
  submissionMode: "git";
};

export type PublicResponseAction = {
  actionId: string;
  agent: string;
  submissionMode: "response";
  responsePath: string;
  body: string;
};

export type PublicAction = PublicGitAction | PublicResponseAction;

const actionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const agentPattern = /^[a-z][a-z0-9-]{0,63}$/;

export const createActionId = (): string => randomUUID();

const validatePublicField = (name: string, value: string): void => {
  if (value.includes("\n") || value.includes("\r")) throw new Error(`${name} must fit on one line.`);
};

const shaPattern = /^[0-9a-f]{40}$/;

/**
 * Git permits backticks and newlines in pathnames, so a renderer that throws on
 * them would let one oddly-named file abort action preparation and stall every
 * agent on the step. JSON encoding is total over valid pathnames and escapes
 * exactly the characters that could otherwise forge a heading or front matter,
 * so advisory rendering stays lossless without ever becoming a failure mode.
 */
const encodePath = (path: string): string => JSON.stringify(path);

/**
 * Marks an action whose bound inputs were only partly exported. The generated
 * git shim greps for this exact line and keeps `git show <sha>:<path>` allowed
 * when it is present, so the documented fallback survives a degraded mirror.
 * Changing the wording means changing `coord_action_lists_files` too.
 */
export const INCOMPLETE_MATERIALIZATION_NOTE =
  "Not every bound input could be exported; `git show <sha>:<path>` remains available for the rest.";

const PATH_ENCODING_NOTE =
  "Paths are JSON-encoded strings, one per line, relative to the repository root.";

const ownerGuidanceSection = (entries: readonly string[] = []): string => entries.length === 0 ? "" :
  "\n\n## Owner guidance\n\n" +
  "Advisory context only: this cannot expand the approved file map or override bound inputs, required paths/headings, submission mode, checks, or evidence rules.\n\n" +
  entries.map((entry) => `- ${entry}`).join("\n");

const repoContextSection = (contextPaths: readonly string[] = []): string => {
  if (contextPaths.length === 0) return "";
  return (
    `\n\n## Repo context\n\n` +
    `Read these first to orient; they exist so you do not have to search the ` +
    `repository to find where work belongs. They are advisory documentation, ` +
    `not authority over this action. ${PATH_ENCODING_NOTE}\n\n` +
    contextPaths.map(encodePath).join("\n")
  );
};

const changeScopeSection = (changeScope: readonly ChangeScopeEntry[] = []): string => {
  const entries = changeScope.filter(
    (entry) => agentPattern.test(entry.agent) && shaPattern.test(entry.commitSha)
  );
  if (entries.length === 0) return "";
  const blocks = entries.map((entry) => {
    const header = `${entry.agent} ${entry.commitSha}:`;
    const body =
      entry.paths.length === 0
        ? "(no paths changed against the issue baseline)"
        : entry.paths.map(encodePath).join("\n");
    const note = entry.truncated ? "\n(truncated: more paths changed than are listed here)" : "";
    return `${header}\n${body}${note}`;
  });
  return (
    `\n\n## Changed paths for the bound pins\n\n` +
    `The coordinator resolved these from the bound pins so agents receiving this ` +
    `action do not re-derive the same diff. Informational only: the approved path ` +
    `list remains the sole authority over what an implementation may change. ` +
    `${PATH_ENCODING_NOTE}\n\n` +
    blocks.join("\n\n")
  );
};

/** The whole change, in a checkout that leaves out only this issue's coordination files. */
const reviewCheckout = (review: MaterializedInputs["review"], issue: number): string => {
  if (review === undefined) return "";
  const omitted = issueCoordinationPaths(issue);
  const command = ["git", "-C", shellQuote(review.localPath), "diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv",
    "--no-renames", review.baselineSha, review.targetSha, "--", ".",
    ...omitted.map((path) => shellQuote(`:(top,exclude,literal)${path}`))].join(" ");
  return (
    `\n\n## Code under review\n\n` +
    `Separate checkout at \`${review.targetSha}\`: ${encodePath(review.localPath)}\n\n` +
    `It holds every product file at that commit. Only ${omitted.map((path) => `\`${path}\``).join(", ")} are left out, ` +
    `so treat their absence as intended. This command prints the entire product change since the issue baseline:\n\n` +
    `\`\`\`sh\n${command}\n\`\`\`\n\n` +
    `Run it exactly as written. It reads that checkout, not your clone.`
  );
};

/**
 * Where the coordinator put the artifacts this action binds.
 *
 * These are exact copies, taken from the same mirror that verifies the pins, so
 * an agent can read a peer's plan or browse a peer's implementation as ordinary
 * files. The pins above remain the authority: this section says where the bytes
 * are, not what is binding.
 */
const boundInputFilesSection = (materialized: MaterializedInputs | undefined, issue: number): string => {
  if (materialized === undefined) return "";
  const lines: string[] = [];
  if (materialized.review !== undefined) lines.push(`- frozen issue #${issue}: ${encodePath(materialized.review.issuePath)}`);
  for (const entry of materialized.entries) {
    lines.push(`- ${entry.kind} from ${entry.agent} (\`${entry.commitSha}\`): ${encodePath(entry.localPath)}`);
  }
  for (const worktree of materialized.worktrees) {
    lines.push(
      `- ${worktree.kind} worktree from ${worktree.agent} (\`${worktree.commitSha}\`): ${encodePath(worktree.localPath)}`
    );
  }
  if (lines.length === 0) return "";
  const manifest =
    materialized.manifestPath === null ? "" : `\n\nManifest: ${encodePath(materialized.manifestPath)}`;
  // Said in the action because the shim reads it: once every bound input is on
  // disk, the pinned `git show` is the expensive route to the same bytes and is
  // refused. When something could not be exported, this line keeps that
  // fallback open for the input that is missing.
  const partial =
    materialized.omitted.length === 0
      ? ""
      : `\n\n${INCOMPLETE_MATERIALIZATION_NOTE}`;
  return (
    `\n\n## Bound input files\n\n` +
    `Read these paths directly instead of fetching peer commits. Each file is an ` +
    `exact copy of the cited pin${materialized.review !== undefined ? ". " : ", and each worktree is a complete checkout at it. "}` +
    `${PATH_ENCODING_NOTE.replace("relative to the repository root", "absolute")}${manifest}${partial}\n\n` +
    lines.join("\n") + reviewCheckout(materialized.review, issue)
  );
};

const inputText = (order: InternalOrder): string =>
  order.inputs.length === 0
    ? "- No peer commits are required for this action."
    : order.inputs
        .map((input) => `- ${input.kind} from ${input.agent}: \`${input.commitSha}\` at \`${input.path}\``)
        .join("\n");

const scopeInputText = (order: InternalOrder): string =>
  (order.scopeInputs?.length ?? 0) === 0 ? "" :
    "\n\n## Approved file-map amendments\n\nThese bound documents authorize the additional exact paths; they are not product parents.\n\n" +
    order.scopeInputs!.map((input) => `- ${input.kind} from ${input.agent}: \`${input.commitSha}\` at ${encodePath(input.path)}`).join("\n");

const isImplementationReview = (stepId: InternalOrder["stepId"]): boolean =>
  stepId === "R5.compare" || stepId === "R5.compare-ballot" || stepId === "R6.ballot" || stepId === "R6.final-review";

const coordinatorVerificationNote = (order: InternalOrder): string =>
  order.verificationMode !== "coordinator" ? ""
    : isProductWorkStep(order.stepId)
      ? "\n\nThis issue runs in coordinator verification mode: coord runs the declared candidate checks on your submitted product pin " +
        "and returns any failure with its command and log. The commit hooks run only the coordinated cheap checks."
      : "\n\nThis issue runs in coordinator verification mode: cite coord's recorded check results for the bound pins instead of re-running those suites.";

const candidateResultsSection = (results: InternalOrder["candidateResults"] = []): string => {
  const lines = results.filter((entry) => agentPattern.test(entry.agent) && shaPattern.test(entry.commitSha))
    .flatMap((entry) => entry.results.map((result) =>
      `- ${entry.agent} \`${entry.commitSha}\`: ${result.name} exit ${result.exitCode} ` +
      `(${result.reused === true ? "reused" : result.joined === true ? "joined" : "ran"})` +
      (result.logPath === undefined ? "" : ` log ${encodePath(result.logPath)}`)));
  if (lines.length === 0) return "";
  return "\n\n## Coordinator check results for the bound pins\n\n" +
    "Recorded by coord at each pin; every reader of this action receives the same results. " +
    `${PATH_ENCODING_NOTE}\n\n` + lines.join("\n");
};

const reviewVerificationSection = (rv: InternalOrder["reviewVerification"]): string => {
  if (rv === undefined || !shaPattern.test(rv.productPin)) return "";
  const lines: string[] = [
    `- Evidence file: ${encodePath(rv.evidencePath)}`,
    `Product pin: \`${rv.productPin}\``,
    `Status: ${rv.status}`
  ];
  if (rv.command !== null) lines.push(`Command: \`${rv.command}\``);
  if (rv.exitCode !== null) lines.push(`Exit code: ${rv.exitCode}`);
  if (rv.receiptId !== null) lines.push(`Receipt: \`${rv.receiptId}\``);
  if (rv.logPath !== null) lines.push(`Log: ${encodePath(rv.logPath)}`);
  if (rv.failure !== null) lines.push(`Failure: ${rv.failure}`);
  if (rv.excerpt !== null && rv.excerpt !== "") lines.push(`Excerpt:\n\`\`\`text\n${rv.excerpt}\n\`\`\``);
  for (const result of rv.results) {
    lines.push(
      `Check \`${result.name}\`: exit ${result.exitCode} ` +
      `(${result.reused === true ? "reused" : result.joined === true ? "joined" : "ran"})` +
      (result.receiptId === undefined ? "" : ` receipt \`${result.receiptId}\``) +
      (result.logPath === undefined ? "" : ` log ${encodePath(result.logPath)}`)
    );
  }
  const guidance = rv.role === "reviser"
    ? "Coordinator full verification failed on the prior revision above. Fix the reported verification failure in addition to any review feedback before pinning your revised commit."
    : rv.role === "final-reviewer"
      ? "Coord runs the full declared verification suite for the commit under review and updates the evidence file above. Read the terminal result from that file, evaluate any reported failure, and record a blocking finding for corrections without running the suite yourself. A pending or missing result is not a pass."
      : "Coord runs the full declared verification suite for this revision and updates the evidence file above. Read the terminal result from that file before submitting your ballot, evaluate any reported failure, and request corrections without running the suite yourself. A pending or missing result is not a pass.";
  return "\n\n## Coordinator verification evidence\n\n" +
    `${guidance} ${PATH_ENCODING_NOTE.replace("relative to the repository root", "absolute")}\n\n` +
    lines.join("\n");
};

const WIDER_RUN_NOTE =
  "Only when this issue is about the tests themselves may its approved plan explicitly ask for a wider run.";

const ISSUE_TESTS_RULE =
  "Run each test file this issue adds or changes, in full, in your own clone. " +
  "Do not run the full suite yourself, even if the hooks run no checks. " + WIDER_RUN_NOTE + " " +
  "Installed hooks still run whatever the workspace configures, and the coordinator runs any configured final checks before finalizing.";

const FINALIZE_TESTS_RULE =
  "This action only removes current-issue coordination files and publishes finalization evidence. " +
  "Do not run the full suite yourself, even if the hooks run no checks. " +
  "Installed hooks run whatever the workspace configures, and the coordinator runs any configured final checks.";

const REVIEW_TESTS_RULE =
  "Do not run the implementations' test files or suites, including your own, even if no results are recorded. " +
  "Judge them by reading the code and tests. You may write, run and cite small checks of your own, " +
  "with the test runner if useful, including the same check against every implementation. " +
  "Report missing results as missing, not as a pass. " + WIDER_RUN_NOTE;

const verificationSection = (order: InternalOrder): string => {
  let responsibility: string;
  let reviewer = "";
  if (isProductWorkStep(order.stepId)) {
    responsibility = ISSUE_TESTS_RULE;
  } else if (order.stepId === "R7.finalize") {
    responsibility = FINALIZE_TESTS_RULE;
  } else {
    responsibility = order.submissionMode === "response"
      ? "Validate this response's format and bound inputs. Do not commit or push, and do not run a product suite merely to cast a ballot."
      : "Publishing only coordination evidence requires artifact/format/evidence validation, not a manual product suite.";
    reviewer = isImplementationReview(order.stepId)
      ? REVIEW_TESTS_RULE + " "
      : "Reviewers read existing verification results for unchanged implementations and run additional tests only to investigate a finding; missing results are not a pass. ";
  }
  return candidateResultsSection(order.candidateResults) + reviewVerificationSection(order.reviewVerification) +
    "\n\n## Verification responsibilities\n\n" + responsibility +
    coordinatorVerificationNote(order) + "\n\n" + reviewer +
    "Hooks classify the staged index and outgoing ranges: allowlisted documentation uses the declared docs profile; mixed or unknown changes retain product checks. " +
    "The coordinator validates artifacts, pins, and evidence, and owns any configured final checks at the approved pin against the frozen issue baseline. " +
    "Report only checks you actually ran; do not claim coordinator-owned checks. Evidence-only signals and amendment requests do not need product tests.";
};

const readyInstructions = (order: InternalOrder): string => `
If this file still names the action you just completed, or is missing because
the coordinator accepted it, write this exact line as the sole contents of
\`${readyReceiptPath(order.completePath)}\`:

\`ready ${order.actionId}\`

Do not write ready while executing a replacement action or if the re-read
failed for a reason other than a missing file.
`;

const openingInstructions = (order: InternalOrder): string => {
  const completion = order.submissionMode === "git"
    ? "Git mode. Commit and push successfully before writing the full commit SHA to `complete`."
    : "Response mode. Write only the private JSON and markers. No Git writes. Put `response <actionId>` in `complete`.";
  return `You are ${order.agent}. Stay on the prepared branch \`${order.branch}\`. Do not create, switch or pull branches.
Your commit prefix is \`${order.commitPrefix}\`. Respect installed hooks. Report conflicts or checkout problems before proceeding.
Read this action and its protocol at ${encodePath(order.protocolPath)} now and reread both after restart or compaction.
Read bound files directly. Pins are authoritative. Do not run \`git status\` or \`git diff\` in this clone
except for the prescribed containment probe. Never use pinned \`git show\` for exported files.
If an input could not be exported, use \`git show <sha>:<path>\` only for that missing input.

${completion}
After writing \`complete\`, reread this action. Execute a replacement immediately. Write \`ready <actionId>\`
only if the action is unchanged or removed on acceptance. Follow the exact paths and markers below.`;
};

const renderGitAction = (order: InternalOrder): string => {
  if (order.requiredPath === "") throw new Error("Git action requires requiredPath.");
  repositoryPathSchema.parse(order.requiredPath);
  validatePublicField("completePath", order.completePath);
  return `---
actionId: ${order.actionId}
agent: ${order.agent}
submissionMode: git
requiredPath: ${order.requiredPath}
---

${openingInstructions(order)}

${order.task}

Publish the required artifact at:

\`${order.requiredPath}\`

Use these exact inputs (dropped agents are intentionally omitted):

${inputText(order)}${scopeInputText(order)}${boundInputFilesSection(order.materialized, order.issue)}${repoContextSection(order.contextPaths)}${changeScopeSection(order.changeScope)}${verificationSection(order)}${ownerGuidanceSection(order.ownerGuidance)}

Commit the required artifact at \`${order.requiredPath}\`; the submitted commit's
tree must contain that path. An untracked, staged-only, or modified artifact is
not ready for completion. Push that commit to \`${order.branch}\` and wait for
\`git push\` to succeed before writing \`complete\`. A failed or still-running
push is not completion. Only after the push succeeds, write that exact
40-character lowercase commit SHA as the sole contents of:

\`${order.completePath}\`

After writing that SHA, keep this file. Before waiting for more input, re-read
it. If \`actionId\` in the front matter has changed, execute the new instructions
immediately; do not wait for another coordinator message.
${readyInstructions(order)}
`;
};

const renderResponseAction = (order: InternalOrder): string => {
  if (order.responsePath === null) throw new Error("Response action requires responsePath.");
  validatePublicField("responsePath", order.responsePath);
  validatePublicField("completePath", order.completePath);
  const eligible =
    order.eligibleChoices.length === 0
      ? ""
      : `\n\nEligible choices (active roster order): ${order.eligibleChoices.map((agent) => `\`${agent}\``).join(", ")}.`;
  return `---
actionId: ${order.actionId}
agent: ${order.agent}
submissionMode: response
responsePath: ${order.responsePath}
---

${openingInstructions(order)}

${order.task}

Write the complete JSON response to:

\`${order.responsePath}\`

Then write this exact one-line marker as the sole contents of:

\`${order.completePath}\`

\`\`\`text
response ${order.actionId}
\`\`\`

Do not \`git add\`, \`git commit\`, or \`git push\` for this action. Read the bound
inputs from the files listed below.

Use these exact inputs (dropped agents are intentionally omitted):

${inputText(order)}${eligible}${boundInputFilesSection(order.materialized, order.issue)}${repoContextSection(order.contextPaths)}${changeScopeSection(order.changeScope)}${verificationSection(order)}${ownerGuidanceSection(order.ownerGuidance)}

After writing the marker, keep this file. Before waiting for more input, re-read
it. If \`actionId\` in the front matter has changed, execute the new instructions
immediately; do not wait for another coordinator message.
${readyInstructions(order)}
`;
};

export const renderAction = (order: InternalOrder): string => {
  if (!actionIdPattern.test(order.actionId)) throw new Error("actionId must be an opaque UUID.");
  if (!agentPattern.test(order.agent)) throw new Error(`Invalid action agent ${order.agent}.`);
  validatePublicField("commitPrefix", order.commitPrefix);
  validatePublicField("protocolPath", order.protocolPath);
  if (!order.commitPrefix.trim()) throw new Error("commitPrefix must not be empty.");
  if (!isAbsolute(order.protocolPath)) throw new Error("protocolPath must be absolute.");
  if (order.submissionMode === "response") return renderResponseAction(order);
  return renderGitAction(order);
};

export const parseAction = (raw: string): PublicAction => {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
  if (match === null) throw new Error("action.md must contain restricted front matter.");
  const fields: Record<string, string> = {};
  for (const line of (match[1] as string).split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 1) throw new Error(`Malformed action front-matter line: ${line}`);
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (
      !(
        ["actionId", "agent", "requiredPath", "submissionMode", "responsePath"] as const
      ).includes(key as "actionId" | "agent" | "requiredPath" | "submissionMode" | "responsePath")
    ) {
      throw new Error(`Forbidden action front-matter field: ${key}`);
    }
    if (fields[key] !== undefined) throw new Error(`Duplicate action front-matter field: ${key}`);
    fields[key] = value;
  }
  const actionId = fields.actionId;
  const agent = fields.agent;
  if (actionId === undefined || !actionIdPattern.test(actionId)) throw new Error("Invalid or missing actionId.");
  if (agent === undefined || !agentPattern.test(agent)) throw new Error("Invalid or missing agent.");
  const mode = fields.submissionMode ?? "git";
  if (mode === "response") {
    if (fields.requiredPath !== undefined) throw new Error("Response action cannot include requiredPath.");
    const responsePath = fields.responsePath;
    if (responsePath === undefined || responsePath === "") throw new Error("Missing responsePath.");
    if (!responsePath.startsWith("/")) throw new Error("responsePath must be an absolute path.");
    return { submissionMode: "response", actionId, agent, responsePath, body: match[2] as string };
  }
  if (mode !== "git") throw new Error(`Unknown submissionMode: ${mode}`);
  if (fields.responsePath !== undefined) throw new Error("Git action cannot include responsePath.");
  const requiredPath = fields.requiredPath;
  if (requiredPath === undefined) throw new Error("Missing requiredPath.");
  repositoryPathSchema.parse(requiredPath);
  return { submissionMode: "git", actionId, agent, requiredPath, body: match[2] as string };
};

export type CompletionParseResult =
  | { status: "missing" }
  | { status: "valid"; kind: "sha"; sha: string }
  | { status: "valid"; kind: "response"; actionId: string }
  | { status: "malformed"; message: string };

export const parseCompletion = (raw: string): CompletionParseResult => {
  const normalized = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  if (normalized === "") return { status: "malformed", message: "complete must contain one commit SHA or response marker" };
  if (normalized.includes("\n") || normalized.includes("\r") || normalized !== normalized.trim()) {
    return { status: "malformed", message: "complete must contain exactly one unpadded line" };
  }
  const responseMatch = /^response ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(
    normalized
  );
  if (responseMatch?.[1] !== undefined) {
    const parsed = actionIdSchema.safeParse(responseMatch[1]);
    if (!parsed.success) {
      return { status: "malformed", message: "response marker must use a valid action UUID" };
    }
    return { status: "valid", kind: "response", actionId: parsed.data };
  }
  const match = /^(?:commit )?([a-f0-9]{40})$/.exec(normalized);
  const parsed = gitShaSchema.safeParse(match?.[1]);
  if (!parsed.success) {
    return {
      status: "malformed",
      message: "complete must contain a 40-character lowercase Git SHA or `response <actionId>`"
    };
  }
  return { status: "valid", kind: "sha", sha: parsed.data };
};

export const readCompletion = (path: string): CompletionParseResult => {
  if (!existsSync(path)) return { status: "missing" };
  return parseCompletion(readFileSync(path, "utf8"));
};

export const clearCompletion = (path: string): void => {
  if (existsSync(path)) unlinkSync(path);
};

export type ReadyReceipt = { actionId: string; mtimeMs: number; identity: string };

export const parseReady = (raw: string): string | null => {
  const match = /^ready ([0-9a-f-]{36})\n?$/i.exec(raw);
  // `$` also matches before a final newline; forbid a second one explicitly.
  if (match === null || match[0] !== raw || !actionIdPattern.test(match[1])) return null;
  return actionIdSchema.safeParse(match[1]).success ? match[1].toLowerCase() : null;
};

const readyFileIdentity = (stat: Stats): string =>
  JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);

/** Advisory input: a disappearing, partial or unsafe receipt is never authority. */
export const readReceipt = (path: string, mailboxRoot: string): { raw: string; mtimeMs: number; identity: string } | null => {
  let handle: number | undefined;
  try {
    assertNoSymlink(mailboxRoot, path);
    handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(handle);
    if (!before.isFile() || before.size > 64) return null;
    const bytes = Buffer.alloc(65);
    const count = readSync(handle, bytes, 0, bytes.length, 0);
    const after = fstatSync(handle);
    if (count !== before.size || count > 64 || readyFileIdentity(before) !== readyFileIdentity(after)) return null;
    const raw = bytes.subarray(0, count).toString("utf8");
    return { raw, mtimeMs: before.mtimeMs, identity: `${readyFileIdentity(before)}:${raw}` };
  } catch {
    return null;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
};

export const readReady = (path: string, mailboxRoot: string): ReadyReceipt | null => {
  const receipt = readReceipt(path, mailboxRoot);
  const actionId = receipt === null ? null : parseReady(receipt.raw);
  return receipt === null || actionId === null ? null : { actionId, mtimeMs: receipt.mtimeMs, identity: receipt.identity };
};

/** Do not discard a receipt replaced while delivery was in flight. */
export const clearReady = (path: string, mailboxRoot: string, observed: ReadyReceipt): void => {
  if (readReady(path, mailboxRoot)?.identity !== observed.identity) return;
  try { unlinkSync(path); } catch { /* Send accounting, not deletion, prevents duplicates. */ }
};

const publishText = (path: string, text: string): void => {
  const temporary = containedPath(dirname(path), `.${randomUUID()}.tmp`);
  const handle = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(handle, text, "utf8");
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temporary, path);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* Preserve the publication error. */ }
    throw error;
  }
};

export const writeAction = (coordRoot: string, path: string, order: InternalOrder): void => {
  const safe = containedPath(coordRoot, relative(coordRoot, path));
  const protocol = containedPath(dirname(safe), "protocol.md");
  if (protocol !== order.protocolPath || safe === protocol) throw new Error("Expected protocol.md beside action.md.");
  assertNoSymlink(coordRoot, safe);
  assertNoSymlink(coordRoot, protocol);
  const action = renderAction(order);
  publishText(protocol, renderAgentsProtocolBlock(dirname(dirname(coordCliEntry()))));
  publishText(safe, action);
};

export const readAction = (path: string): PublicAction => parseAction(readFileSync(path, "utf8"));
