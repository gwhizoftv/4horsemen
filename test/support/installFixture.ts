import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { install, uninstall } from "../../src/install.js";
import {
  declaredChecks,
  ensureBuilt,
  makeGitRepo,
  makeLocalProduct,
  makeProduct,
  makeTempDirectory,
  passingVerify,
  repoRoot,
  seedTrackingRef,
  setOriginUrl,
  silence,
  writeDeclaration,
  type LocalProduct,
  type ProductFixture,
  type ProductKind,
  type TempFixture
} from "./workspaceFixture.js";

export const fixtures: TempFixture[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

const register = <T extends TempFixture>(fixture: T): T => {
  fixtures.push(fixture);
  return fixture;
};

/** A directory only: no Git and no build. */
export const tempDirectory = (): TempFixture => register(makeTempDirectory());

/** An uncommitted worktree without an origin. */
export const gitRepo = (): LocalProduct => {
  ensureBuilt();
  return register(makeGitRepo());
};

/** Committed `main` and an origin URL with nothing behind it, for installs refused before cloning. */
export const localProduct = (kind: ProductKind = "go"): LocalProduct => {
  ensureBuilt();
  const fixture = register(makeLocalProduct(kind));
  setOriginUrl(fixture);
  return fixture;
};

/** The state after a push, without the remote, for installs that never fetch. */
export const trackedProduct = (kind: ProductKind = "go", name?: string): LocalProduct => {
  ensureBuilt();
  const fixture = register(makeLocalProduct(kind, name));
  seedTrackingRef(fixture);
  return fixture;
};

/** A real bare origin, for reinstalls that fetch and for tests that push or clone. */
export const product = (kind: ProductKind = "go"): ProductFixture => {
  ensureBuilt();
  return register(makeProduct(kind));
};

export const installOnce = (
  fixture: LocalProduct,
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

export const uninstallOnce = (fixture: LocalProduct, overrides: Partial<Parameters<typeof uninstall>[0]> = {}) =>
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
