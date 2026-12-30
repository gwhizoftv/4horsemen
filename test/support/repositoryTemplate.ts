import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach } from "vitest";
import { makeTempDirectory } from "./workspaceFixture.js";

/**
 * Build a folder of repositories once per test file, then hand every case its
 * own copy. A copy starts no Git process, and a remote that names another
 * repository in the folder names the copy's. Call it at the top of the file.
 */
export const repositoryTemplate = <T>(build: (root: string) => T): (() => { root: string; built: T }) => {
  let template: { root: string; built: T } | undefined;
  const cleanups: Array<() => void> = [];
  const directory = (into: Array<() => void>): string => {
    const { workspaceRoot, cleanup } = makeTempDirectory("coord-repositories-");
    into.push(cleanup);
    return workspaceRoot;
  };
  const once: Array<() => void> = [];
  afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });
  afterAll(() => { for (const cleanup of once.splice(0)) cleanup(); });
  return () => {
    if (template === undefined) {
      const root = directory(once);
      template = { root, built: build(root) };
    }
    const root = directory(cleanups);
    cpSync(template.root, root, { recursive: true });
    for (const name of readdirSync(root)) {
      const config = [join(root, name, ".git/config"), join(root, name, "config")].find((path) => existsSync(path));
      if (config !== undefined) writeFileSync(config, readFileSync(config, "utf8").replaceAll(template.root, root));
    }
    return { root, built: template.built };
  };
};
