import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { trackedPath } from "./gitExec.js";
import type { EffectOptions } from "./setupWorkspace.js";
import type { CoordinatorConfig } from "./state.js";

export const renderAgentsProtocolBlock = (installRoot: string): string =>
  readFileSync(join(installRoot, "templates", "product", "AGENTS.protocol.md"), "utf8");

const productInstructions = (installRoot: string, config: CoordinatorConfig): string =>
  readFileSync(join(installRoot, "templates", "product", "AGENTS.md"), "utf8")
    .replaceAll("{{PROJECT}}", config.project)
    .replaceAll("{{BASE_BRANCH}}", config.baseBranch)
    .replaceAll("{{TOOLCHAIN}}", config.toolchain ?? "declared in the owner workspace config");

const instructionNames = (root: string): string[] =>
  readdirSync(root).filter(name => name.toLowerCase() === "agents.md");

export const writeProductAgentsProtocol = (
  productRoot: string, installRoot: string, config: CoordinatorConfig, options: EffectOptions
): boolean => {
  const path = join(productRoot, "AGENTS.md");
  if (instructionNames(productRoot).length || trackedPath(productRoot, path)) return false;
  const text = productInstructions(installRoot, config);
  if (!options.dryRun) writeFileSync(path, text, { flag: "wx" });
  options.changes.push(`write ${path}`);
  options.log(`${options.dryRun ? "would write" : "wrote"} ${path}\n`);
  return true;
};

/** Matching bytes alone never establish ownership. Recheck before carrying
 * the stamp forward or removing an opt-in file. */
export const ownsProductInstructions = (config: CoordinatorConfig): boolean => {
  const stamp = config.coordination;
  if (!stamp?.wroteAgentsMd) return false;
  const root = stamp.productRoot;
  const path = join(root, "AGENTS.md");
  try {
    const names = instructionNames(root);
    return names.length === 1 && names[0] === "AGENTS.md" && lstatSync(path).isFile() &&
      !!lstatSync(join(root, ".git")) && !trackedPath(root, path) &&
      readFileSync(path).equals(Buffer.from(productInstructions(stamp.installRoot, config)));
  } catch {
    // A missing template or unverifiable checkout cannot authorize deletion.
    return false;
  }
};
