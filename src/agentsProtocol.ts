import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { findTrackedPath } from "./gitExec.js";
import { coordCliEntry } from "./githubAuth.js";

type Effects = { dryRun: boolean; log: (message: string) => void; changes: string[] };

const defaultInstallRoot = (): string => resolve(dirname(coordCliEntry()), "..");

const protocolTemplate = (installRoot: string): string =>
  join(installRoot, "templates", "product", "AGENTS.protocol.md");

/**
 * Render the coordinator protocol text shipped with this coordinator install,
 * without legacy HTML overlay delimiters. Delivered at `protocol.md` beside
 * each agent's `action.md` in the issue runtime.
 */
export const renderAgentsProtocolBlock = (installRoot = defaultInstallRoot()): string =>
  `${readFileSync(protocolTemplate(installRoot), "utf8").trimEnd()}\n`;

export type ProductAgentsTemplateInput = {
  installRoot: string;
  project: string;
  baseBranch: string;
  toolchain: string | undefined;
};

/** Pure render of the opt-in `--write-product` `AGENTS.md` introduction. */
export const renderProductAgentsMd = (input: ProductAgentsTemplateInput): string => {
  const template = join(input.installRoot, "templates", "product", "AGENTS.md");
  const intro = readFileSync(template, "utf8")
    .replaceAll("{{PROJECT}}", input.project)
    .replaceAll("{{BASE_BRANCH}}", input.baseBranch)
    .replaceAll("{{TOOLCHAIN}}", input.toolchain ?? "declared in the owner workspace config")
    .trimEnd();
  return `${intro}\n`;
};

const findDiskAgentsEntry = (productRoot: string): string | null => {
  if (!existsSync(productRoot)) return null;
  return readdirSync(productRoot).find((entry) => entry.toLowerCase() === "agents.md") ?? null;
};

export const isUnchangedOwnedProductAgentsMd = (
  input: ProductAgentsTemplateInput & { productRoot: string }
): boolean => {
  try {
    if (findTrackedPath(input.productRoot, "AGENTS.md") !== null) return false;
    if (findDiskAgentsEntry(input.productRoot) !== "AGENTS.md") return false;
    const path = join(input.productRoot, "AGENTS.md");
    if (!lstatSync(path).isFile()) return false;
    return readFileSync(path, "utf8") === renderProductAgentsMd(input);
  } catch {
    return false;
  }
};

export const computeWroteProductAgentsMd = (input: {
  writeProduct: boolean;
  productRoot: string;
  installRoot: string;
  project: string;
  baseBranch: string;
  toolchain: string | undefined;
  previousProductRoot?: string;
  previousWroteAgentsMd?: boolean;
}): boolean => {
  if (!input.writeProduct) return false;
  if (findTrackedPath(input.productRoot, "AGENTS.md") !== null) return false;
  const existing = findDiskAgentsEntry(input.productRoot);
  if (existing === null) return true;
  if (
    input.previousWroteAgentsMd === true &&
    input.previousProductRoot !== undefined &&
    resolve(input.previousProductRoot) === resolve(input.productRoot)
  ) {
    return isUnchangedOwnedProductAgentsMd(input);
  }
  return false;
};

/**
 * Opt-in `--write-product` helper: create `AGENTS.md` exclusively only when no
 * case-equivalent file exists on disk, in the Git index, or in `HEAD`. Never
 * overwrites or appends to an existing or tracked product `AGENTS.md`.
 */
export const writeProductAgentsProtocol = (input: {
  productRoot: string;
  installRoot: string;
  project: string;
  baseBranch: string;
  toolchain: string | undefined;
  createdFile: boolean;
  options: Effects;
}): void => {
  const tracked = findTrackedPath(input.productRoot, "AGENTS.md");
  if (tracked !== null) {
    input.options.log(`AGENTS.md (${tracked}) is git-tracked in ${input.productRoot}; leaving it untouched\n`);
    return;
  }
  const existing = findDiskAgentsEntry(input.productRoot);
  if (existing !== null) {
    if (input.createdFile && isUnchangedOwnedProductAgentsMd(input)) {
      input.options.log(`AGENTS.md already current in ${input.productRoot}\n`);
      return;
    }
    input.options.log(`${existing} already exists in ${input.productRoot}; leaving it untouched\n`);
    return;
  }
  if (!input.createdFile) return;

  const path = join(input.productRoot, "AGENTS.md");
  const content = renderProductAgentsMd(input);
  input.options.changes.push(`write ${path}`);
  if (input.options.dryRun) {
    input.options.log(`would write ${path}\n`);
    return;
  }
  const handle = openSync(path, "wx");
  try {
    writeFileSync(handle, content, "utf8");
  } finally {
    closeSync(handle);
  }
  input.options.log(`wrote ${path}\n`);
};

/**
 * Remove the opt-in product `AGENTS.md` on uninstall only when this install
 * created it, it is still untracked (case-insensitively), it is the exact
 * regular filename, and its bytes still match the generated template.
 */
export const removeProductAgentsFile = (input: {
  productRoot: string;
  installRoot: string;
  project: string;
  baseBranch: string;
  toolchain: string | undefined;
  options: Effects;
}): { removed: boolean; kept: boolean; reason?: string } => {
  const tracked = findTrackedPath(input.productRoot, "AGENTS.md");
  if (tracked !== null) {
    return { removed: false, kept: true, reason: `${tracked} is git-tracked` };
  }
  const existing = findDiskAgentsEntry(input.productRoot);
  if (existing === null) return { removed: false, kept: false };
  if (existing !== "AGENTS.md") {
    return { removed: false, kept: true, reason: `${existing} is not the generated AGENTS.md` };
  }
  const path = join(input.productRoot, "AGENTS.md");
  if (!isUnchangedOwnedProductAgentsMd(input)) {
    return { removed: false, kept: true, reason: `${path} was edited after installation or its template is unavailable` };
  }
  input.options.changes.push(`remove ${path}`);
  if (!input.options.dryRun) rmSync(path);
  input.options.log(`${input.options.dryRun ? "would remove" : "removed"} ${path}\n`);
  return { removed: true, kept: false };
};
