import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { renderAgentsProtocolBlock } from "./agentsProtocol.js";
import { coordCliEntry } from "./githubAuth.js";
import { assertNoSymlink, containedPath, readyReceiptPath } from "./paths.js";
import { actionIdSchema, gitShaSchema, repositoryPathSchema } from "./protocol.js";
import type { ChangeScopeEntry, InternalOrder, MaterializedInputs } from "./steps.js";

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

/**
 * Where the coordinator put the artifacts this action binds.
 *
 * These are exact copies, taken from the same mirror that verifies the pins, so
 * an agent can read a peer's plan or browse a peer's implementation as ordinary
 * files. The pins above remain the authority: this section says where the bytes
 * are, not what is binding.
 */
const boundInputFilesSection = (materialized: MaterializedInputs | undefined): string => {
  if (materialized === undefined) return "";
  const lines: string[] = [];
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
    `exact copy of the cited pin, and each worktree is a complete checkout at it. ` +
    `${PATH_ENCODING_NOTE.replace("relative to the repository root", "absolute")}${manifest}${partial}\n\n` +
    lines.join("\n")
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

const coordinatorVerificationNote = (order: InternalOrder): string =>
  order.verificationMode !== "coordinator" ? ""
    : ["R4.implement", "R6.revise"].includes(order.stepId)
      ? "\n\nThis issue runs in coordinator verification mode: coord runs the declared candidate checks on your submitted product pin " +
        "and returns any failure with its command and log. Run focused tests while developing; do not run the full suite yourself. " +
        "The commit hooks run only the coordinated cheap checks."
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

const verificationSection = (order: InternalOrder): string => {
  const responsibility = order.submissionMode === "response"
    ? "Validate this response's format and bound inputs. Do not commit or push, and do not run a product suite merely to cast a ballot."
    : ["R4.implement", "R6.revise", "R7.finalize"].includes(order.stepId)
      ? "Run focused tests while developing. The hooks own mandatory commit/push checks; do not manually duplicate their full commands immediately before committing."
      : "Publishing only coordination evidence requires artifact/format/evidence validation, not a manual product suite.";
  return candidateResultsSection(order.candidateResults) + "\n\n## Verification responsibilities\n\n" + responsibility +
    coordinatorVerificationNote(order) + "\n\n" +
    "Reviewers read existing verification results for unchanged implementations and run additional tests only to investigate a finding; missing results are not a pass. " +
    "Hooks classify the staged index and outgoing ranges: allowlisted documentation uses the declared docs profile; mixed or unknown changes retain product checks. " +
    "The coordinator validates artifacts, pins, and evidence, and owns final checks at the approved pin against the frozen issue baseline. " +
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

/**
 * The rules an agent needs on every action, said in the action itself: one that
 * restarts or compacts may have nothing else in context. The shim greps actions
 * for the bound-files heading and INCOMPLETE_MATERIALIZATION_NOTE at the start
 * of a line, so neither may begin a line here.
 */
const openingRules = (order: InternalOrder): string => {
  validatePublicField("protocolPath", order.protocolPath);
  validatePublicField("commitPrefix", order.commitPrefix);
  const submission = order.submissionMode === "response"
    ? "This is a response action: write only the private JSON response and the completion marker `response <actionId>`. Do not commit or push."
    : `This is a Git action: commit the artifact with a subject starting \`${order.commitPrefix}\`, push it successfully, then write the full commit SHA as the completion marker.`;
  return `You are the \`${order.agent}\` agent. Read this file and the protocol at
\`${order.protocolPath}\` now, and read both again after any restart or context compaction.

- Branch: coordination has already checked this clone out on \`${order.branch}\`. Do not create that branch, switch away from it, or pull. Start every commit subject with \`${order.commitPrefix}\`.
- ${submission}
- Read bound files directly from the paths listed in this action; the cited pins remain authoritative. Do not run \`git status\` or \`git diff\` in this clone, or a pinned \`git show\` for an exported file. The only exceptions are a containment check this action or the protocol requests, and a pinned read of an input this action says was not exported.
- Respect the Git hooks. If other instructions conflict with this action or the protocol, or the clone looks wrong, report it before acting instead of repairing it by hand.
- After writing \`complete\`, re-read this file. Execute a replacement action immediately. Write the \`ready\` file only when this action is unchanged or was removed on acceptance.`;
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

${openingRules(order)}

${order.task}

Publish the required artifact at:

\`${order.requiredPath}\`

Use these exact inputs (dropped agents are intentionally omitted):

${inputText(order)}${scopeInputText(order)}${boundInputFilesSection(order.materialized)}${repoContextSection(order.contextPaths)}${changeScopeSection(order.changeScope)}${verificationSection(order)}${ownerGuidanceSection(order.ownerGuidance)}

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

${openingRules(order)}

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

${inputText(order)}${eligible}${boundInputFilesSection(order.materialized)}${repoContextSection(order.contextPaths)}${changeScopeSection(order.changeScope)}${verificationSection(order)}${ownerGuidanceSection(order.ownerGuidance)}

After writing the marker, keep this file. Before waiting for more input, re-read
it. If \`actionId\` in the front matter has changed, execute the new instructions
immediately; do not wait for another coordinator message.
${readyInstructions(order)}
`;
};

export const renderAction = (order: InternalOrder): string => {
  if (!actionIdPattern.test(order.actionId)) throw new Error("actionId must be an opaque UUID.");
  if (!agentPattern.test(order.agent)) throw new Error(`Invalid action agent ${order.agent}.`);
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
export const readReady = (path: string, mailboxRoot: string): ReadyReceipt | null => {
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
    const actionId = parseReady(raw);
    return actionId === null ? null : { actionId, mtimeMs: before.mtimeMs, identity: `${readyFileIdentity(before)}:${raw}` };
  } catch {
    return null;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
};

/** Do not discard a receipt replaced while delivery was in flight. */
export const clearReady = (path: string, mailboxRoot: string, observed: ReadyReceipt): void => {
  if (readReady(path, mailboxRoot)?.identity !== observed.identity) return;
  try { unlinkSync(path); } catch { /* Send accounting, not deletion, prevents duplicates. */ }
};

const writeAtomicText = (path: string, text: string): void => {
  const temporary = containedPath(dirname(path), `.${randomUUID()}.tmp`);
  try {
    const handle = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(handle, text, "utf8");
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
};

/**
 * Publish the protocol, then the action that names it. Every publication goes
 * through here, so an action can never appear without its protocol. The text
 * comes from the running coordinator's own checkout, whatever the agent clone or
 * recorded install holds.
 */
export const writeAction = (coordRoot: string, path: string, order: InternalOrder): void => {
  const safe = containedPath(coordRoot, relative(coordRoot, path));
  const protocol = containedPath(dirname(safe), "protocol.md");
  if (resolve(order.protocolPath) !== protocol) {
    throw new Error(`Action protocol path ${order.protocolPath} is not beside ${safe}.`);
  }
  assertNoSymlink(coordRoot, dirname(safe));
  assertNoSymlink(coordRoot, protocol);
  const action = renderAction(order);
  const protocolText = renderAgentsProtocolBlock(resolve(dirname(coordCliEntry()), ".."));
  writeAtomicText(protocol, protocolText);
  writeAtomicText(safe, action);
};

export const readAction = (path: string): PublicAction => parseAction(readFileSync(path, "utf8"));
