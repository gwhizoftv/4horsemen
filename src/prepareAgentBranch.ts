import { existsSync } from "node:fs";
import { git, gitOrThrow, isGitWorktree } from "./gitExec.js";

export type PrepareAgentIssueBranchResult = {
  agent: string;
  clone: string;
  branch: string;
  action: "created" | "checked-out" | "already-on-branch" | "skipped-missing";
};

export type CloneBaseReadyResult = {
  agent: string;
  clone: string;
  branch: string;
  action: "checked-out" | "already-base" | "refused" | "skipped-missing";
  discardedPaths: string[];
  /** The verified base commit on success, or null for a skip/refusal. */
  baseTip: string | null;
  /** True only when baseTip was resolved by this pass's successful origin fetch. */
  baseSynced: boolean;
  reason?: string;
};

export type CloneReadinessDiscardPolicy = "finished-issue-only" | "force-wipe";

/** Expected all-or-nothing refusal used by wipe before it mutates any clone. */
export class AgentCloneReadinessRefusal extends Error {
  readonly clones: string[];

  constructor(clones: readonly string[]) {
    super(`uncommitted changes in ${clones.join(", ")}`);
    this.name = "AgentCloneReadinessRefusal";
    this.clones = [...clones];
  }
}

export const issueBranchFor = (template: string, issue: number, agent: string): string =>
  template.replaceAll("{issue}", String(issue)).replaceAll("{agent}", agent);

const commitExists = (clone: string, sha: string): boolean =>
  git(clone, "cat-file", "-e", `${sha}^{commit}`).exitCode === 0;

const startPoint = (clone: string, baselineSha: string, baseBranch: string): string => {
  if (commitExists(clone, baselineSha)) return baselineSha;
  git(clone, "fetch", "--quiet", "origin");
  if (commitExists(clone, baselineSha)) return baselineSha;
  const originBase = git(clone, "rev-parse", "--verify", `origin/${baseBranch}^{commit}`);
  if (originBase.exitCode === 0) return originBase.stdout.trim();
  const localBase = git(clone, "rev-parse", "--verify", `${baseBranch}^{commit}`);
  if (localBase.exitCode === 0) return localBase.stdout.trim();
  throw new Error(
    `Cannot resolve issue baseline ${baselineSha} in ${clone}. Fetch origin and retry.`
  );
};

/** Porcelain status lines are `XY <path>`; the path starts at column 3. */
const statusPath = (line: string): string => line.slice(3);

/** Dirty paths that must block a checkout. */
export const blockingDirtyPaths = (clone: string): readonly string[] =>
  git(clone, "status", "--porcelain")
    .stdout.split("\n")
    .filter((line) => line.trim() !== "");

/**
 * Refuse to hand a clone to an agent unless it is actually ready.
 *
 * Both callers start agent CLIs only after `prepareAgentIssueBranches` returns,
 * so throwing here keeps "checked out before the agent is started" true rather
 * than merely intended.
 */
const readinessProblems = (result: PrepareAgentIssueBranchResult): readonly string[] => {
  const head = git(result.clone, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  const problems: string[] = [];
  if (head !== result.branch) problems.push(`HEAD is ${head || "detached"}, not ${result.branch}`);
  return problems;
};

const assertClonesReady = (results: readonly PrepareAgentIssueBranchResult[]): void => {
  for (const result of results) {
    if (result.action === "skipped-missing") continue;
    const problems = readinessProblems(result);
    if (problems.length > 0) {
      throw new Error(
        `Agent clone ${result.clone} is not ready for ${result.branch}: ${problems.join("; ")}. ` +
          "Agents were not started."
      );
    }
  }
};

/**
 * Put each agent clone on `issue-N/<agent>` before any harness starts: checks
 * out the issue branch at the baseline (or an existing issue branch without
 * resetting it), preserving same-branch WIP and leaving repository instruction
 * files untouched.
 */
export const prepareAgentIssueBranches = (input: {
  agents: readonly { id: string; root: string }[];
  issue: number;
  branchTemplate: string;
  baselineSha: string;
  baseBranch: string;
  log?: (message: string) => void;
}): PrepareAgentIssueBranchResult[] => {
  const log = input.log ?? (() => undefined);
  // Same-branch WIP needs no checkout. Share the read-only snapshot with base
  // readiness, but not its discard policy: preparation never discards work.
  const snapshots = snapshotCloneReadiness(input);
  const dirty = snapshots.filter(
    ({ available, head, branch, dirtyLines }) => available && head !== branch && dirtyLines.length > 0
  );
  if (dirty.length > 0) {
    // Untracked-only leftovers (a sandboxed package cache, say) are not work to
    // commit; point at the command that discards them instead of "stash".
    const untrackedOnly = dirty.every(({ dirtyLines }) => dirtyLines.every((line) => line.startsWith("?? ")));
    const reset = `coord reset-clones ${input.issue} --force (preview with --dry-run)`;
    throw new Error(
      `Refusing to check out issue branches: uncommitted changes in ` +
        `${dirty.map(({ clone, dirtyLines }) => `${clone} (${dirtyLines.map(statusPath).join(", ")})`).join("; ")}. ` +
        (untrackedOnly
          ? `These are untracked files only; if they are leftovers, discard them and return the clones to base with ${reset}. `
          : `Commit/stash them, then retry; untracked-only leftovers can be discarded with ${reset}. `) +
        "Nothing has been changed."
    );
  }

  const results: PrepareAgentIssueBranchResult[] = [];
  for (const snapshot of snapshots) {
    const agent = { id: snapshot.agent, root: snapshot.clone };
    const branch = snapshot.branch;
    if (!snapshot.available) {
      log(`skip missing clone for ${agent.id}: ${agent.root}\n`);
      results.push({
        agent: agent.id,
        clone: agent.root,
        branch,
        action: "skipped-missing"
      });
      continue;
    }

    const onBranch = git(agent.root, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
    if (onBranch !== snapshot.head) {
      throw new Error(`Agent clone ${agent.root} changed branches during preparation. Retry without switching agent branches.`);
    }
    if (onBranch === branch) {
      log(`${agent.id} already on ${branch}\n`);
      results.push({
        agent: agent.id,
        clone: agent.root,
        branch,
        action: "already-on-branch"
      });
      continue;
    }

    let action: "created" | "checked-out" = "checked-out";
    const hasLocal = git(agent.root, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`).exitCode === 0;
    if (hasLocal) {
      gitOrThrow(agent.root, "checkout", "--quiet", branch);
      log(`checked out existing ${branch} in ${agent.root}\n`);
    } else {
      const tip = startPoint(agent.root, input.baselineSha, input.baseBranch);
      gitOrThrow(agent.root, "checkout", "--quiet", "-B", branch, tip);
      action = "created";
      log(`created ${branch} at ${tip.slice(0, 12)} in ${agent.root}\n`);
    }
    results.push({ agent: agent.id, clone: agent.root, branch, action });
  }

  assertClonesReady(results);
  return results;
};

type CloneReadinessSnapshot = {
  agent: string;
  clone: string;
  branch: string;
  available: boolean;
  head: string;
  dirtyLines: readonly string[];
};

const snapshotCloneReadiness = (input: {
  agents: readonly { id: string; root: string }[];
  issue: number;
  branchTemplate: string;
}): CloneReadinessSnapshot[] =>
  input.agents.map((agent) => {
    const branch = issueBranchFor(input.branchTemplate, input.issue, agent.id);
    if (!existsSync(agent.root) || !isGitWorktree(agent.root)) {
      return { agent: agent.id, clone: agent.root, branch, available: false, head: "", dirtyLines: [] };
    }
    return {
      agent: agent.id,
      clone: agent.root,
      branch,
      available: true,
      head: git(agent.root, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim(),
      dirtyLines: blockingDirtyPaths(agent.root)
    };
  });

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const refusedResult = (
  snapshot: CloneReadinessSnapshot,
  reason: string,
  discardedPaths: string[] = []
): CloneBaseReadyResult => ({
  agent: snapshot.agent,
  clone: snapshot.clone,
  branch: snapshot.branch,
  action: "refused",
  discardedPaths,
  baseTip: null,
  baseSynced: false,
  reason
});

type CloneBaseTarget =
  | { kind: "target"; sha: string; ref: string; synced: boolean; fallbackReason?: string }
  | { kind: "refuse"; reason: string };

/**
 * Resolve where one clone can safely land before any worktree discard begins.
 *
 * A fresh origin tip is preferred. Agent clones must not keep unpushed local
 * base history: when origin is reachable, checkout always targets
 * `origin/<base>` (resetting a diverged local base via `checkout -B`). When
 * origin cannot be fetched, the local base is an auditable offline fallback so
 * a transient network failure does not recreate the leftover-WIP dead end this
 * cleanup exists to remove.
 */
const resolveCloneBaseTarget = (
  snapshot: Pick<CloneReadinessSnapshot, "clone">,
  baseBranch: string
): CloneBaseTarget => {
  const fetched = git(
    snapshot.clone,
    "fetch",
    "--quiet",
    "origin",
    `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`
  );
  const originBase = git(snapshot.clone, "rev-parse", "--verify", `origin/${baseBranch}^{commit}`);
  const localBase = git(snapshot.clone, "rev-parse", "--verify", `refs/heads/${baseBranch}^{commit}`);

  if (fetched.exitCode === 0 && originBase.exitCode === 0) {
    return {
      kind: "target",
      sha: originBase.stdout.trim(),
      ref: `origin/${baseBranch}`,
      synced: true
    };
  }

  const fetchFailure =
    fetched.exitCode === 0
      ? `origin/${baseBranch} was unavailable after fetch`
      : `fetch failed: ${fetched.stderr.trim() || fetched.stdout.trim() || "git fetch failed"}`;
  if (localBase.exitCode === 0) {
    return {
      kind: "target",
      sha: localBase.stdout.trim(),
      ref: baseBranch,
      synced: false,
      fallbackReason: fetchFailure
    };
  }
  // A pre-existing tracking ref is still useful when the clone has no local
  // base yet, but it is explicitly not called synchronized after a failed fetch.
  if (originBase.exitCode === 0) {
    return {
      kind: "target",
      sha: originBase.stdout.trim(),
      ref: `origin/${baseBranch}`,
      synced: false,
      fallbackReason: fetchFailure
    };
  }
  return {
    kind: "refuse",
    reason: `cannot resolve a local or fetched ${baseBranch} in ${snapshot.clone} (${fetchFailure})`
  };
};

/**
 * Check out base, discarding only the paths the caller already decided to
 * discard, then verify the clone landed where it should. Shared by issue
 * completion and manual-mode cleanup.
 */
const checkOutCloneBase = (input: {
  snapshot: CloneReadinessSnapshot;
  action: "checked-out" | "already-base";
  baseBranch: string;
  baseTarget: Extract<CloneBaseTarget, { kind: "target" }>;
  discardedPaths: readonly string[];
  log: (message: string) => void;
}): CloneBaseReadyResult => {
  const { snapshot, action, baseBranch, baseTarget, discardedPaths, log } = input;
  let failure: string | null = null;
  let discarded: string[] = [];
  try {
    if (discardedPaths.length > 0) {
      log(
        `${snapshot.agent} discarding ${discardedPaths.length} path(s) in ${snapshot.clone}: ` +
          `${discardedPaths.join(", ")}\n`
      );
      gitOrThrow(snapshot.clone, "reset", "--hard", "HEAD");
      gitOrThrow(snapshot.clone, "clean", "-fd");
      discarded = [...discardedPaths];
      log(`${snapshot.agent} discarded ${discarded.length} path(s) in ${snapshot.clone}\n`);
    }
    if (baseTarget.ref === baseBranch) {
      gitOrThrow(snapshot.clone, "checkout", "--quiet", baseBranch);
    } else {
      gitOrThrow(snapshot.clone, "checkout", "--quiet", "-B", baseBranch, baseTarget.ref);
    }
  } catch (error) {
    failure = errorMessage(error);
  }

  if (failure !== null) {
    log(`refused clone readiness for ${snapshot.agent}: ${failure}\n`);
    return refusedResult(snapshot, failure, discarded);
  }

  const head = git(snapshot.clone, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  const headSha = git(snapshot.clone, "rev-parse", "HEAD").stdout.trim();
  const problems: string[] = [];
  if (head !== baseBranch) problems.push(`HEAD is ${head || "detached"}, not ${baseBranch}`);
  if (headSha !== baseTarget.sha) {
    problems.push(`HEAD ${headSha || "is missing"} is not expected base ${baseTarget.sha}`);
  }
  if (problems.length > 0) {
    const reason = problems.join("; ");
    log(`refused clone readiness for ${snapshot.agent}: ${reason}\n`);
    return refusedResult(snapshot, reason, discarded);
  }

  log(
    `${snapshot.agent} checked out ${baseBranch} at ${baseTarget.sha.slice(0, 12)}` +
      `${baseTarget.synced ? "" : " (offline fallback)"}\n`
  );
  return {
    agent: snapshot.agent,
    clone: snapshot.clone,
    branch: snapshot.branch,
    action,
    discardedPaths: discarded,
    baseTip: baseTarget.sha,
    baseSynced: baseTarget.synced
  };
};

/**
 * End an issue with agent clones ready for the next one.
 *
 * Completion uses the default per-clone refusal: eligible clones are cleaned
 * even when an unrelated dirty branch makes another clone ineligible. Wipe
 * selects `refuse-all` so its historical "Nothing has been changed" dirty gate
 * remains a batch preflight. Neither mode authors commits, stashes, or pushes.
 */
export const makeAgentClonesBaseReady = (input: {
  agents: readonly { id: string; root: string }[];
  issue: number;
  branchTemplate: string;
  baseBranch: string;
  discardPolicy?: CloneReadinessDiscardPolicy;
  batchPolicy?: "continue" | "refuse-all";
  dryRun?: boolean;
  log?: (message: string) => void;
}): CloneBaseReadyResult[] => {
  const log = input.log ?? (() => undefined);
  const discardPolicy = input.discardPolicy ?? "finished-issue-only";
  const dryRun = input.dryRun === true;
  const snapshots = snapshotCloneReadiness(input);
  const ineligible = snapshots.filter(
    (snapshot) =>
      snapshot.available &&
      snapshot.dirtyLines.length > 0 &&
      snapshot.head !== snapshot.branch &&
      discardPolicy !== "force-wipe"
  );
  if (input.batchPolicy === "refuse-all" && ineligible.length > 0) {
    throw new AgentCloneReadinessRefusal(ineligible.map(({ clone }) => clone));
  }

  const baseTargets = new Map<string, CloneBaseTarget>();
  if (!dryRun) {
    for (const snapshot of snapshots) {
      if (!snapshot.available || ineligible.includes(snapshot)) continue;
      baseTargets.set(snapshot.clone, resolveCloneBaseTarget(snapshot, input.baseBranch));
    }
    if (input.batchPolicy === "refuse-all") {
      const baseRefusals = snapshots.filter(
        (snapshot) => baseTargets.get(snapshot.clone)?.kind === "refuse"
      );
      if (baseRefusals.length > 0) {
        const blocked = baseRefusals.map(({ clone }) => clone).join(", ");
        return snapshots.map((snapshot) => {
          if (!snapshot.available) {
            log(`skip missing clone for ${snapshot.agent}: ${snapshot.clone}\n`);
            return {
              agent: snapshot.agent,
              clone: snapshot.clone,
              branch: snapshot.branch,
              action: "skipped-missing",
              discardedPaths: [],
              baseTip: null,
              baseSynced: false
            };
          }
          const target = baseTargets.get(snapshot.clone);
          const reason =
            target?.kind === "refuse"
              ? target.reason
              : `another agent clone cannot be made base-ready (${blocked}); no worktrees were changed.`;
          log(`refused clone readiness for ${snapshot.agent}: ${reason}\n`);
          return refusedResult(snapshot, reason);
        });
      }
    }
  }

  const results: CloneBaseReadyResult[] = [];
  for (const snapshot of snapshots) {
    if (!snapshot.available) {
      log(`skip missing clone for ${snapshot.agent}: ${snapshot.clone}\n`);
      results.push({
        agent: snapshot.agent,
        clone: snapshot.clone,
        branch: snapshot.branch,
        action: "skipped-missing",
        discardedPaths: [],
        baseTip: null,
        baseSynced: false
      });
      continue;
    }

    const discardedPaths = snapshot.dirtyLines.map(statusPath);
    if (
      discardedPaths.length > 0 &&
      snapshot.head !== snapshot.branch &&
      discardPolicy !== "force-wipe"
    ) {
      const reason =
        `HEAD is ${snapshot.head || "detached"}, not ${snapshot.branch}; ` +
        "commit/stash the unrelated work, or run coord reset-clones --force " +
        "(or wipe-issue --force). Nothing has been changed.";
      log(`refused clone readiness for ${snapshot.agent}: ${reason}\n`);
      results.push(refusedResult(snapshot, reason));
      continue;
    }

    const action = snapshot.head === input.baseBranch ? "already-base" : "checked-out";
    if (dryRun) {
      log(
        `${discardedPaths.length > 0 ? `would discard ${discardedPaths.join(", ")} and ` : ""}` +
          `would check out ${input.baseBranch} at origin/${input.baseBranch} in ${snapshot.clone}\n`
      );
      results.push({
        agent: snapshot.agent,
        clone: snapshot.clone,
        branch: snapshot.branch,
        action,
        discardedPaths,
        baseTip: null,
        baseSynced: false
      });
      continue;
    }

    const baseTarget = baseTargets.get(snapshot.clone);
    if (baseTarget === undefined || baseTarget.kind === "refuse") {
      const reason = baseTarget?.reason ?? `cannot resolve ${input.baseBranch} in ${snapshot.clone}`;
      log(`refused clone readiness for ${snapshot.agent}: ${reason}\n`);
      results.push(refusedResult(snapshot, reason));
      continue;
    }
    if (!baseTarget.synced) {
      log(
        `${snapshot.agent} using fallback ${baseTarget.ref} at ${baseTarget.sha.slice(0, 12)} ` +
          `because ${baseTarget.fallbackReason ?? `origin/${input.baseBranch} is unavailable`}\n`
      );
    } else {
      const localBase = git(snapshot.clone, "rev-parse", "--verify", `refs/heads/${input.baseBranch}^{commit}`);
      if (
        localBase.exitCode === 0 &&
        localBase.stdout.trim() !== baseTarget.sha &&
        git(snapshot.clone, "merge-base", "--is-ancestor", localBase.stdout.trim(), baseTarget.sha).exitCode !== 0
      ) {
        log(
          `${snapshot.agent} resetting diverged local ${input.baseBranch} ` +
            `(${localBase.stdout.trim().slice(0, 12)}) to ${baseTarget.ref} ` +
            `(${baseTarget.sha.slice(0, 12)})\n`
        );
      }
    }
    results.push(checkOutCloneBase({ snapshot, action, baseBranch: input.baseBranch, baseTarget, discardedPaths, log }));
  }
  return results;
};

const isAncestor = (clone: string, commit: string, of: string): boolean =>
  git(clone, "merge-base", "--is-ancestor", commit, of).exitCode === 0;

/** The commit origin has at `ref` right now, read without moving any local ref. */
const remoteTip = (clone: string, ref: string): { sha: string | null } | { error: string } => {
  const listed = git(clone, "ls-remote", "origin", ref);
  if (listed.exitCode !== 0) return { error: listed.stderr.trim() || "git ls-remote origin failed" };
  const line = listed.stdout.split("\n").find((entry) => entry.endsWith(`\t${ref}`));
  return { sha: line?.split("\t")[0] ?? null };
};

/**
 * `dry-run` changes nothing, not even remote-tracking refs. `preflight` may
 * fetch but never touches a worktree. `apply` re-checks from scratch and then
 * checks out base.
 */
export type ManualReadinessPhase = "dry-run" | "preflight" | "apply";

type ManualPlan = {
  snapshot: CloneReadinessSnapshot;
  target: Extract<CloneBaseTarget, { kind: "target" }> | null;
  reason: string | null;
};

const planManualClone = (agent: { id: string; root: string }, baseBranch: string, fetch: boolean): ManualPlan => {
  if (!existsSync(agent.root) || !isGitWorktree(agent.root)) {
    return {
      snapshot: { agent: agent.id, clone: agent.root, branch: "", available: false, head: "", dirtyLines: [] },
      target: null,
      reason: null
    };
  }
  const head = git(agent.root, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  const snapshot: CloneReadinessSnapshot = {
    agent: agent.id,
    clone: agent.root,
    branch: head,
    available: true,
    head,
    dirtyLines: blockingDirtyPaths(agent.root)
  };
  const refuse = (reason: string): ManualPlan => ({ snapshot, target: null, reason });
  if (snapshot.dirtyLines.length > 0) {
    return refuse(`uncommitted changes (${snapshot.dirtyLines.map(statusPath).join(", ")}); commit and push, or stash them, first`);
  }

  // Publication is judged against origin as it is now, never a local base or
  // a tracking ref left behind by an earlier fetch.
  let baseSha: string;
  if (fetch) {
    const target = resolveCloneBaseTarget(snapshot, baseBranch);
    if (target.kind === "refuse") return refuse(target.reason);
    if (!target.synced) return refuse(`cannot verify publication against origin (${target.fallbackReason ?? "fetch failed"})`);
    baseSha = target.sha;
  } else {
    const base = remoteTip(agent.root, `refs/heads/${baseBranch}`);
    if ("error" in base) return refuse(`cannot verify publication against origin (${base.error})`);
    if (base.sha === null) return refuse(`origin has no ${baseBranch}`);
    if (!commitExists(agent.root, base.sha)) {
      return refuse(`origin/${baseBranch} has commits not fetched here; run without --dry-run to fetch and verify`);
    }
    baseSha = base.sha;
  }
  let upstreamSha: string | null = null;
  const merge = git(agent.root, "config", "--get", `branch.${head}.merge`).stdout.trim();
  if (head !== "HEAD" && merge !== "" && git(agent.root, "config", "--get", `branch.${head}.remote`).stdout.trim() === "origin") {
    const upstream = remoteTip(agent.root, merge);
    if ("error" in upstream) return refuse(`cannot verify publication against origin (${upstream.error})`);
    upstreamSha = upstream.sha;
    if (upstreamSha !== null && !commitExists(agent.root, upstreamSha) && fetch) {
      git(agent.root, "fetch", "--quiet", "origin", merge);
    }
    if (upstreamSha !== null && !commitExists(agent.root, upstreamSha)) upstreamSha = null;
  }
  if (!isAncestor(agent.root, "HEAD", baseSha) && !(upstreamSha !== null && isAncestor(agent.root, "HEAD", upstreamSha))) {
    return refuse(`${head === "HEAD" ? "detached HEAD" : head} has commits that are neither on origin's copy of ` +
      `its upstream nor in origin/${baseBranch}; push or merge them first`);
  }
  const localBase = git(agent.root, "rev-parse", "--verify", `refs/heads/${baseBranch}^{commit}`);
  if (localBase.exitCode === 0 && !isAncestor(agent.root, localBase.stdout.trim(), baseSha)) {
    return refuse(`local ${baseBranch} has commits not in origin/${baseBranch}; push them first`);
  }
  return { snapshot, target: { kind: "target", sha: baseSha, ref: `origin/${baseBranch}`, synced: true }, reason: null };
};

/**
 * End owner-driven manual mode with every clone back on base, or change none.
 *
 * Unlike issue completion this never discards anything: manual work has no
 * issue branch that coordination already published. The whole batch is
 * checked first against origin, and a single clone with uncommitted work,
 * a HEAD that origin does not hold in its upstream or the base, or a local
 * base ahead of origin refuses every clone. Branch refs are never moved or
 * deleted, except the local base fast-forwarding to origin's.
 */
export const makeManualClonesBaseReady = (input: {
  agents: readonly { id: string; root: string }[];
  baseBranch: string;
  phase?: ManualReadinessPhase;
  log?: (message: string) => void;
}): CloneBaseReadyResult[] => {
  const log = input.log ?? (() => undefined);
  const { baseBranch } = input;
  const phase = input.phase ?? "apply";
  const plans = input.agents.map((agent) => planManualClone(agent, baseBranch, phase !== "dry-run"));

  const refused = plans.filter((plan) => plan.reason !== null);
  return plans.map(({ snapshot, target, reason }): CloneBaseReadyResult => {
    if (!snapshot.available) {
      log(`skip missing clone for ${snapshot.agent}: ${snapshot.clone}\n`);
      return {
        agent: snapshot.agent,
        clone: snapshot.clone,
        branch: "",
        action: "skipped-missing",
        discardedPaths: [],
        baseTip: null,
        baseSynced: false
      };
    }
    if (reason !== null || target === null || refused.length > 0) {
      const why = reason ?? `another clone is not ready (${refused.map(({ snapshot: other }) => other.agent).join(", ")}); no clone was changed`;
      log(`refused clone readiness for ${snapshot.agent}: ${why}\n`);
      return refusedResult(snapshot, why);
    }
    const action = snapshot.head === baseBranch ? "already-base" : "checked-out";
    if (phase !== "apply") {
      log(`would check out ${baseBranch} at ${target.ref} (${target.sha.slice(0, 12)}) in ${snapshot.clone}\n`);
      return {
        agent: snapshot.agent,
        clone: snapshot.clone,
        branch: snapshot.branch,
        action,
        discardedPaths: [],
        baseTip: null,
        baseSynced: false
      };
    }
    return checkOutCloneBase({ snapshot, action, baseBranch, baseTarget: target, discardedPaths: [], log });
  });
};
