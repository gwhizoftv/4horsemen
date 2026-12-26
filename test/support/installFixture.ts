import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { install, uninstall } from "../../src/install.js";
import {
  configureLocalOrigin,
  declaredChecks,
  ensureBuilt,
  makeGitRepo,
  makeLocalProduct,
  makeProduct,
  makeTempDirectory,
  passingVerify,
  repoRoot,
  seedTrackingRef,
  silence,
  writeDeclaration,
  type GitRepoFixture,
  type ProductFixture,
  type ProductKind,
  type TempDirectoryFixture
} from "./workspaceFixture.js";

export const fixtures: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

export const tempDirectory = (prefix = "coord-temp-"): TempDirectoryFixture => {
  const fixture = makeTempDirectory(prefix);
  fixtures.push(fixture);
  return fixture;
};

export const gitRepo = (name = "myserver"): GitRepoFixture => {
  ensureBuilt();
  const fixture = makeGitRepo(name);
  fixtures.push(fixture);
  return fixture;
};

export const localProduct = (
  kind: ProductKind = "go",
  options: { name?: string; originUrl?: string | false } = {}
): GitRepoFixture => {
  ensureBuilt();
  const fixture = makeLocalProduct(kind, options.name);
  fixtures.push(fixture);
  if (options.originUrl !== false) configureLocalOrigin(fixture.productRoot, options.originUrl);
  return fixture;
};

export const trackedProduct = (
  kind: ProductKind = "go",
  options: { name?: string; originUrl?: string; branch?: string } = {}
): GitRepoFixture => {
  ensureBuilt();
  const fixture = makeLocalProduct(kind, options.name);
  fixtures.push(fixture);
  seedTrackingRef(fixture.productRoot, options);
  return fixture;
};

export const product = (kind: ProductKind = "go"): ProductFixture => {
  ensureBuilt();
  const fixture = makeProduct(kind);
  fixtures.push(fixture);
  return fixture;
};

export const installOnce = (
  fixture: GitRepoFixture,
  overrides: Partial<Parameters<typeof install>[0]> = {}
): ReturnType<typeof install> => {
  const io = silence();
  return install({
    installRoot: repoRoot,
    productRoot: fixture.productRoot,
    coordRoot: fixture.coordRoot,
    agents: ["claude"],
    profile: "solo",
    writeProduct: false,
    vendor: false,
    bootstrap: false,
    dryRun: false,
    log: io.log,
    declarePath: writeDeclaration(fixture.workspaceRoot, { checks: declaredChecks, verify: passingVerify }),
    // Never the owner's real home: an Antigravity install writes user-global settings there.
    home: join(fixture.workspaceRoot, "home"),
    ...overrides
  });
};

export const uninstallOnce = (fixture: GitRepoFixture, overrides: Partial<Parameters<typeof uninstall>[0]> = {}) =>
  uninstall({
    coordRoot: fixture.coordRoot,
    productRoot: fixture.productRoot,
    deleteClones: false,
    wipeRuntime: false,
    deleteCoordination: false,
    force: false,
    dryRun: false,
    log: silence().log,
    home: join(fixture.workspaceRoot, "home"),
    ...overrides
  });
