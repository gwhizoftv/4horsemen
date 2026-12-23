import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { trackedPaths } from "./gitExec.js";

type Effects = { dryRun: boolean; log: (message: string) => void; changes: string[] };

/** The protocol text published beside each action. */
export const renderAgentsProtocolBlock = (installRoot: string): string =>
  readFileSync(join(installRoot, "templates", "product", "AGENTS.protocol.md"), "utf8");

export type ProductAgentsInput = {
  productRoot: string;
  installRoot: string;
  project: string;
  baseBranch: string;
  toolchain: string | undefined;
};

const renderProductAgents = (input: ProductAgentsInput): string =>
  readFileSync(join(input.installRoot, "templates", "product", "AGENTS.md"), "utf8")
    .replaceAll("{{PROJECT}}", input.project)
    .replaceAll("{{BASE_BRANCH}}", input.baseBranch)
    .replaceAll("{{TOOLCHAIN}}", input.toolchain ?? "declared in the owner workspace config");

/** Any spelling of AGENTS.md on disk, in the index or in HEAD belongs to the product. */
export const productAgentsEntry = (productRoot: string): string | null =>
  readdirSync(productRoot).find((name) => name.toLowerCase() === "agents.md") ??
  trackedPaths(productRoot, ["AGENTS.md"])[0] ?? null;

/**
 * True only for an untracked regular file still holding exactly what coord would
 * write. Matching text alone is not ownership; callers also need the install stamp.
 */
export const productAgentsUnchanged = (input: ProductAgentsInput): boolean => {
  try {
    const path = join(input.productRoot, "AGENTS.md");
    return readdirSync(input.productRoot).includes("AGENTS.md") && lstatSync(path).isFile() &&
      trackedPaths(input.productRoot, ["AGENTS.md"]).length === 0 &&
      readFileSync(path, "utf8") === renderProductAgents(input);
  } catch {
    // An unreadable file, inventory or template proves nothing: keep the file.
    return false;
  }
};

export const writeProductAgents = (input: ProductAgentsInput & { options: Effects }): void => {
  const existing = productAgentsEntry(input.productRoot);
  if (existing !== null) {
    input.options.log(`${existing} already belongs to ${input.productRoot}; leaving it unchanged\n`);
    return;
  }
  const path = join(input.productRoot, "AGENTS.md");
  const content = renderProductAgents(input);
  input.options.changes.push(`write ${path}`);
  if (!input.options.dryRun) writeFileSync(path, content, { encoding: "utf8", flag: "wx" });
  input.options.log(`${input.options.dryRun ? "would write" : "wrote"} ${path}\n`);
};

/** Remove a file the install stamp says coord created; false means it was kept. */
export const removeProductAgents = (input: ProductAgentsInput & { options: Effects }): boolean => {
  const path = join(input.productRoot, "AGENTS.md");
  if (!existsSync(path)) return true;
  if (!productAgentsUnchanged(input)) return false;
  input.options.changes.push(`remove ${path}`);
  if (!input.options.dryRun) rmSync(path);
  input.options.log(`${input.options.dryRun ? "would remove" : "removed"} ${path}\n`);
  return true;
};
