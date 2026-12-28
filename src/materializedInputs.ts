import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { git } from "./gitExec.js";
import { sha256 } from "./hash.js";
import type { BareMirror } from "./mirror.js";
import {
  assertNoSymlink,
  containedPath,
  inputPacketPath,
  inputWorktreePath,
  type IssueRuntimePaths
} from "./paths.js";
import { issueCoordinationPaths } from "./protocol.js";
import type { BoundInput, MaterializedInputEntry, MaterializedInputs, MaterializedWorktree } from "./steps.js";

/**
 * Bound inputs whose `commitSha`/`path` names a coordination document. These are
 * small, and are exported as files.
 */
export const MATERIALIZED_MARKDOWN_KINDS: ReadonlySet<string> = new Set([
  "plan", "review", "selected-plan", "amendment-request", "approved-amendment-request", "amendment-approval",
  "plan-ballot", "plan-verify-ballot", "plan-revision", "consensus-ballot", "check-proposal",
  "final-review", "final-fix"
]);

/** The exact product an independent reviewer reads, exported by `materializeFinalReview` alone. */
export const REVIEW_TARGET_KIND = "review-target";

/**
 * Bound inputs whose `commitSha` is a product pin. These are exported as
 * complete detached worktrees: comparing or revising an implementation needs
 * imports, tests, and configuration that a list of changed paths does not carry.
 */
export const MATERIALIZED_PIN_KINDS: ReadonlySet<string> = new Set([
  "implementation",
  "revision",
  "prior-revision",
  "consensus"
]);

/** The subset of the mirror this module needs; a test can supply a stub. */
export type MaterializationMirror = Pick<BareMirror, "readBlob" | "materializeWorktree" | "removeWorktree">;

const canonical = (input: BoundInput): string =>
  [input.kind, input.agent, input.commitSha, input.path].join(" ");

/**
 * Identity of a packet: the set of coordination documents actually inside it.
 *
 * Deliberately not `computeInputSetHash` from `src/evidence.ts`, which hashes
 * every bound input including product pins. A comparison action binds only pins,
 * so keying a document packet by that value would name a directory holding
 * nothing, whose hash still changed for reasons the directory does not contain.
 */
export const computeInputSetHash = (inputs: readonly BoundInput[]): string =>
  sha256(
    inputs
      .filter((input) => MATERIALIZED_MARKDOWN_KINDS.has(input.kind))
      .map(canonical)
      .sort()
      .join("\n")
  );

/** Directory label for one document inside a packet. */
const entryDirectory = (input: BoundInput): string =>
  `${input.kind}-${input.agent}-${input.commitSha.slice(0, 8)}`;

/**
 * Files are written `0o400`; directories stay `0o700`.
 *
 * The file mode is what stops a harness rewriting materialized content in place.
 * Making the *directory* read-only would additionally stop the coordinator
 * deleting it later: `rmSync` then fails with ENOTEMPTY and `git worktree
 * remove` with a permission error, which turns issue teardown into a hard
 * failure. What keeps these trees safe to grant is that they hold nothing but
 * copies of artifacts already bound into the reading agent's own action.
 */
const writeReadOnlyFile = (path: string, contents: string): void => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, contents, { encoding: "utf8", mode: 0o400 });
};

/**
 * Export everything the current action binds into the issue runtime.
 *
 * Documents go to `inputs/<hash>/`, content-addressed so re-preparing the same
 * action reuses the packet rather than rewriting bytes an agent may be reading.
 * Product pins go to `worktrees/<agent>-<sha8>/`, one per distinct pin, so four
 * agents comparing the same four pins cost four worktrees rather than sixteen.
 *
 * An input that cannot be produced is omitted and named in `omitted`, never
 * fatal — the same rule `resolveChangeScope` follows, and for the same reason:
 * this is convenience state, the pins in the action remain the authority, and
 * failing preparation would stall every agent on the step over a read none of
 * them needed. The wrapper keeps `git show <sha>:<path>` available precisely so
 * an omitted input still has a route. The invariant that matters is the one this
 * preserves: every path the action lists exists on disk.
 */
type PacketManifest = { entries: MaterializedInputEntry[]; omitted: string[] };

/**
 * Read a finished packet's own record of itself.
 *
 * Returns null for anything unreadable or shaped wrong, so a damaged packet is
 * simply rebuilt rather than trusted.
 */
const readPacketManifest = (
  manifestPath: string,
  inputSetHash: string,
  expected: readonly BoundInput[]
): PacketManifest | null => {
  if (!existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      inputSetHash?: unknown;
      entries?: unknown;
      omitted?: unknown;
    };
    // Identity first: a packet that does not claim to be this input set is not
    // this input set, whatever its directory is called.
    if (parsed.inputSetHash !== inputSetHash) return null;
    if (!Array.isArray(parsed.entries)) return null;
    const entries = parsed.entries as MaterializedInputEntry[];
    const wanted = new Set(expected.map((bound) => `${bound.kind}\0${bound.agent}\0${bound.commitSha}\0${bound.path}`));
    if (entries.length !== wanted.size) return null;
    for (const entry of entries) {
      if (typeof entry?.localPath !== "string" || typeof entry.sha256 !== "string") return null;
      if (!wanted.has(`${entry.kind}\0${entry.agent}\0${entry.commitSha}\0${entry.path}`)) return null;
      if (!existsSync(entry.localPath)) return null;
      // The digest, not merely the path. Checking only that a file is present
      // lets a packet whose bytes were replaced be handed to every agent on the
      // step as verified peer input, under a pin that still looks correct.
      if (sha256(readFileSync(entry.localPath, "utf8")) !== entry.sha256) return null;
    }
    const omitted = Array.isArray(parsed.omitted) ? (parsed.omitted as string[]) : [];
    return { entries, omitted };
  } catch {
    return null;
  }
};

/**
 * The commit a materialized worktree actually holds, or null if it cannot be
 * read. Uses the scrubbed synchronous runner, so an ambient `GIT_DIR` cannot
 * redirect the answer at the one place it would matter most.
 */
const worktreeHead = (localPath: string): string | null => {
  const result = git(localPath, "rev-parse", "HEAD");
  if (result.exitCode !== 0) return null;
  const head = result.stdout.trim();
  return /^[0-9a-f]{40}$/.test(head) ? head : null;
};

/**
 * Make every file under a materialized tree read-only, leaving directories
 * writable.
 *
 * Directory modes are deliberately untouched: a read-only directory stops the
 * coordinator unlinking its own children, which turns `git worktree remove` and
 * issue teardown into hard failures. File modes stop an agent editing a peer's
 * materialized copy in place, which is the realistic accident. It is a speed
 * bump rather than a guarantee — the granted parent stays writable — so it is
 * not relied on for anything.
 */
const makeFilesReadOnly = (root: string): void => {
  let stat;
  try {
    stat = lstatSync(root);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (!stat.isDirectory()) {
    try {
      chmodSync(root, stat.mode & 0o111 ? 0o500 : 0o400);
    } catch {
      // A file we cannot chmod is not worth failing preparation over.
    }
    return;
  }
  for (const entry of readdirSync(root)) makeFilesReadOnly(join(root, entry));
};

/** Write a packet beside its final place, then move it there whole, so no reader finds half of one. */
const publishPacket = async (paths: IssueRuntimePaths, directory: string, write: (staging: string) => Promise<void> | void): Promise<void> => {
  const staging = containedPath(paths.issueInputsRoot, `.${randomUUID()}.tmp`);
  assertNoSymlink(paths.coordRoot, directory);
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    await write(staging);
    mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
    renameSync(staging, directory);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

/** Reuse this checkout unless it is stale, else export it again and make it read-only. A failure leaves nothing behind. */
const prepareCheckout = async (input: {
  mirror: MaterializationMirror;
  localPath: string;
  commitSha: string;
  stale: () => boolean;
  /** Runs on a new checkout before it becomes read-only. */
  filter?: () => void;
  verify?: () => void;
}): Promise<void> => {
  const { mirror, localPath } = input;
  if (existsSync(localPath)) {
    if (!input.stale()) return;
    await mirror.removeWorktree(localPath);
    rmSync(localPath, { recursive: true, force: true });
  }
  mkdirSync(dirname(localPath), { recursive: true, mode: 0o700 });
  try {
    await mirror.materializeWorktree(localPath, input.commitSha);
    input.filter?.();
    makeFilesReadOnly(localPath);
    input.verify?.();
  } catch (error) {
    await mirror.removeWorktree(localPath);
    rmSync(localPath, { recursive: true, force: true });
    throw error;
  }
};

export const materializeBoundInputs = async (input: {
  mirror: MaterializationMirror;
  paths: IssueRuntimePaths;
  inputs: readonly BoundInput[];
}): Promise<MaterializedInputs> => {
  const omitted: string[] = [];
  const documents = input.inputs.filter((bound) => MATERIALIZED_MARKDOWN_KINDS.has(bound.kind));

  let inputSetHash: string | null = null;
  let packetDir: string | null = null;
  let manifestPath: string | null = null;
  let entries: MaterializedInputEntry[] = [];

  if (documents.length > 0) {
    // Hashed from the bound set alone, so the packet a given action needs is
    // named before anything is read. That is what lets an existing packet be
    // recognised without touching the mirror at all.
    inputSetHash = computeInputSetHash(documents);
    packetDir = inputPacketPath(input.paths, inputSetHash);
    manifestPath = containedPath(packetDir, "manifest.json");

    const reused = readPacketManifest(manifestPath, inputSetHash, documents);
    if (reused === null && existsSync(packetDir)) {
      // Present but not trustworthy: identity, coverage, or a digest did not
      // hold. Rebuild rather than serve it, and say so — a packet that changed
      // under a content address is worth an operator seeing.
      omitted.push(`packet ${packetDir} failed validation and was rebuilt`);
      rmSync(packetDir, { recursive: true, force: true });
    }
    if (reused !== null) {
      // The packet is immutable and content-addressed, so its manifest is a
      // complete record of it. Re-reading each blob to rebuild the same entries
      // would put one `git show` per bound document on every single action
      // preparation — the exact per-read cost this whole change exists to
      // remove, moved from the agents onto the coordinator.
      entries = reused.entries;
      omitted.push(...reused.omitted);
    } else {
      const directory = packetDir;
      await publishPacket(input.paths, directory, async (staging) => {
        for (const bound of documents) {
          const blob = await input.mirror.readBlob(bound.commitSha, bound.path);
          if (blob === null) {
            omitted.push(`${bound.kind} from ${bound.agent}: ${bound.commitSha}:${bound.path} is unreadable`);
            continue;
          }
          const relative = join(entryDirectory(bound), bound.path);
          writeReadOnlyFile(containedPath(staging, relative), blob);
          entries.push({ ...bound, sha256: sha256(blob), localPath: containedPath(directory, relative) });
        }
        writeReadOnlyFile(
          containedPath(staging, "manifest.json"),
          `${JSON.stringify({ inputSetHash, entries, omitted }, null, 2)}\n`
        );
      });
    }
  }

  const worktrees: MaterializedWorktree[] = [];
  const seen = new Set<string>();
  for (const bound of input.inputs) {
    if (!MATERIALIZED_PIN_KINDS.has(bound.kind)) continue;
    if (seen.has(bound.commitSha)) continue;
    seen.add(bound.commitSha);
    const localPath = inputWorktreePath(input.paths, bound.agent, bound.commitSha);
    assertNoSymlink(input.paths.coordRoot, localPath);
    try {
      // `<agent>-<sha8>` is not a unique function of the pin: two pins for one
      // agent sharing eight hex characters resolve here. Reusing on the path
      // alone would let an action cite one commit while pointing every reader
      // at another's tree — wrong code, correct-looking SHA, no symptom.
      await prepareCheckout({ mirror: input.mirror, localPath, commitSha: bound.commitSha,
        stale: () => worktreeHead(localPath) !== bound.commitSha });
    } catch (error) {
      omitted.push(
        `${bound.kind} worktree from ${bound.agent} at ${bound.commitSha}: ${(error as Error).message}`
      );
      continue;
    }
    worktrees.push({ kind: bound.kind, agent: bound.agent, commitSha: bound.commitSha, localPath });
  }

  return { inputSetHash, packetDir, manifestPath, entries, worktrees, omitted };
};

const reviewWorktreePath = (paths: IssueRuntimePaths, targetSha: string): string =>
  containedPath(paths.issueWorktreesRoot, `final-review-${targetSha}`);

/** Same type, content and executable bit; the read-only bits coord sets do not count. */
const sameFile = (left: string, right: string): boolean => {
  const [a, b] = [left, right].map((path) => lstatSync(path, { throwIfNoEntry: false }));
  if (a === undefined || b === undefined) return false;
  if (a.isSymbolicLink() && b.isSymbolicLink()) return readlinkSync(left) === readlinkSync(right);
  return a.isFile() && b.isFile() && (a.mode & 0o100) === (b.mode & 0o100) && a.size === b.size &&
    readFileSync(left).equals(readFileSync(right));
};

/** Files checked out by one git command, well inside the system's argument limit. */
const CHECKOUT_BATCH = 500;

/**
 * True when every path holds exactly what checking it out writes. Git calls an
 * untouched file modified when adding it again would not reproduce its blob, as
 * with one committed with CRLF line endings under `* text eol=lf`. So check those
 * files out again elsewhere, through the same filters, and compare.
 */
const matchesFreshCheckout = (root: string, paths: readonly string[]): boolean => {
  if (paths.length === 0) return true;
  const fresh = mkdtempSync(join(tmpdir(), "coord-review-"));
  try {
    for (let at = 0; at < paths.length; at += CHECKOUT_BATCH) {
      if (git(root, "checkout-index", "--force", `--prefix=${fresh}/`, "--", ...paths.slice(at, at + CHECKOUT_BATCH)).exitCode !== 0) return false;
    }
    return paths.every((path) => sameFile(join(fresh, path), join(root, path)));
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
};

/** Null when the filtered checkout is exactly the target product; otherwise what is wrong. */
const reviewWorktreeProblem = (root: string, issue: number, baselineSha: string, targetSha: string, unused: boolean): string | null => {
  if (worktreeHead(root) !== targetSha) return `does not hold ${targetSha}`;
  if (git(root, "cat-file", "-e", `${baselineSha}^{commit}`).exitCode !== 0) return `cannot read the issue baseline ${baselineSha}`;
  for (const path of issueCoordinationPaths(issue)) {
    const target = containedPath(root, path);
    assertNoSymlink(root, dirname(target));
    if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) return `still contains ${path}`;
  }
  const status = git(root, "status", "--porcelain=v1", "-z", `--untracked-files=${unused ? "all" : "no"}`, "--", ".",
    ...issueCoordinationPaths(issue).map((path) => `:(top,exclude,literal)${path}`));
  if (status.exitCode !== 0) return `cannot be inspected: ${status.stderr.trim()}`;
  const entries = status.stdout.split("\0").filter((entry) => entry !== "");
  // " M" is the only state an untouched file can show; anything staged, added, deleted or retyped is a real change.
  return entries.every((entry) => entry.startsWith(" M ")) && matchesFreshCheckout(root, entries.map((entry) => entry.slice(3)))
    ? null : "has modified product files";
};

/**
 * Everything one final review reads: the approved documents, the frozen issue,
 * and a separate checkout of the whole product without this issue's own
 * coordination files. Unlike ordinary inputs nothing here is optional, so any
 * missing piece throws and the caller retries instead of sending a partial review.
 *
 * `unused` also rejects leftovers from an earlier review; a refresh of an order
 * already in use must not rebuild a checkout under its reader for those.
 */
export const materializeFinalReview = async (input: {
  mirror: MaterializationMirror;
  paths: IssueRuntimePaths;
  inputs: readonly BoundInput[];
  issue: number;
  baselineSha: string;
  issueText: string;
  unused: boolean;
}): Promise<MaterializedInputs> => {
  const targets = input.inputs.filter((bound) => bound.kind === REVIEW_TARGET_KIND);
  const target = targets[0];
  if (target === undefined || targets.length !== 1) throw new Error("A final review needs exactly one product target.");
  const documents = input.inputs.filter((bound) => MATERIALIZED_MARKDOWN_KINDS.has(bound.kind));
  if (!documents.some((bound) => bound.kind === "selected-plan")) throw new Error("The approved plan for the final review is unavailable.");
  const packet = await materializeBoundInputs({ mirror: input.mirror, paths: input.paths, inputs: documents });
  if (packet.entries.length !== documents.length) {
    throw new Error(`Final review documents are unavailable: ${packet.omitted.join("; ")}`);
  }

  const identity = sha256(JSON.stringify(["final-review-v1", input.baselineSha, target.commitSha, sha256(input.issueText), packet.inputSetHash]));
  const directory = inputPacketPath(input.paths, identity);
  const issuePath = containedPath(directory, "issue.md");
  assertNoSymlink(input.paths.coordRoot, issuePath);
  if (!existsSync(issuePath) || readFileSync(issuePath, "utf8") !== input.issueText) {
    rmSync(directory, { recursive: true, force: true });
    await publishPacket(input.paths, directory, (staging) => writeReadOnlyFile(containedPath(staging, "issue.md"), input.issueText));
  }

  const localPath = reviewWorktreePath(input.paths, target.commitSha);
  assertNoSymlink(input.paths.coordRoot, localPath);
  const problem = (unused: boolean) => reviewWorktreeProblem(localPath, input.issue, input.baselineSha, target.commitSha, unused);
  await prepareCheckout({ mirror: input.mirror, localPath, commitSha: target.commitSha,
    stale: () => problem(input.unused) !== null,
    filter: () => {
      for (const path of issueCoordinationPaths(input.issue)) {
        const omitted = containedPath(localPath, path);
        assertNoSymlink(localPath, dirname(omitted));
        rmSync(omitted, { recursive: true, force: true });
      }
    },
    verify: () => {
      const found = problem(true);
      if (found !== null) throw new Error(`The final review checkout ${found}.`);
    }
  });
  return { ...packet, omitted: [], review: { localPath, issuePath, baselineSha: input.baselineSha, targetSha: target.commitSha } };
};

/** Directory labels the given inputs require; anything else is superseded. */
export const worktreeLabelsFor = (paths: IssueRuntimePaths, inputs: readonly BoundInput[]): Set<string> =>
  new Set(inputs.flatMap((bound) =>
    MATERIALIZED_PIN_KINDS.has(bound.kind) ? [basename(inputWorktreePath(paths, bound.agent, bound.commitSha))]
      : bound.kind === REVIEW_TARGET_KIND ? [basename(reviewWorktreePath(paths, bound.commitSha))] : []));

/**
 * Drop worktrees no longer bound by any current action.
 *
 * Unregistering through the mirror comes first and deleting second: pruning a
 * registration whose directory still exists collects nothing, so the reverse
 * order leaves exactly the dangling entries this is meant to prevent.
 */
export const pruneSupersededWorktrees = async (input: {
  mirror: Pick<BareMirror, "removeWorktree">;
  paths: IssueRuntimePaths;
  keep: ReadonlySet<string>;
}): Promise<string[]> => {
  if (!existsSync(input.paths.issueWorktreesRoot)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(input.paths.issueWorktreesRoot)) {
    if (input.keep.has(name)) continue;
    const target = containedPath(input.paths.issueWorktreesRoot, name);
    await input.mirror.removeWorktree(target);
    rmSync(target, { recursive: true, force: true });
    removed.push(target);
  }
  return removed;
};
