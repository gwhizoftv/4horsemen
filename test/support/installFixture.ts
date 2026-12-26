import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { install, uninstall } from "../../src/install.js";
import {
  declaredChecks,
  ensureBuilt,
  git,
  makeGitRepo,
  makeLocalProduct,
  makeProduct,
  makeTempDirectory,
  seedTrackingRef,
  passingVerify,
  repoRoot,
  silence,
  writeDeclaration,
  type LocalProduct,
  type ProductFixture,
  type ProductKind,
  type TempDirectory
} from "./workspaceFixture.js";

const fixtures: TempDirectory[] = [];
const track = <T extends TempDirectory>(fixture: T): T => {
  fixtures.push(fixture);
  return fixture;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

export const tempDirectory = () => track(makeTempDirectory());

export const tempProject = () => {
  const { workspaceRoot } = tempDirectory();
  const productRoot = join(workspaceRoot, "myserver");
  mkdirSync(productRoot);
  return { workspaceRoot, productRoot };
};

export const gitRepo = () => track(makeGitRepo());

/** Pass installer preflight without seeding shared history or contacting a server. */
export const localProduct = (kind: ProductKind = "go") => {
  ensureBuilt();
  const fixture = track(makeLocalProduct(kind));
  git(fixture.productRoot, "remote", "add", "origin", join(fixture.workspaceRoot, "unused.git"));
  return fixture;
};

export const trackedProduct = (kind: ProductKind = "go", name?: string) => {
  ensureBuilt();
  return track(seedTrackingRef(makeLocalProduct(kind, name)));
};

export const product = (kind: ProductKind = "go"): ProductFixture => {
  ensureBuilt();
  return track(makeProduct(kind));
};

type InstallPaths = Pick<LocalProduct, "workspaceRoot" | "productRoot" | "coordRoot">;

export const installOnce = (
  fixture: InstallPaths,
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

export const uninstallOnce = (fixture: InstallPaths, overrides: Partial<Parameters<typeof uninstall>[0]> = {}) =>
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
