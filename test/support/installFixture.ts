import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { install, uninstall } from "../../src/install.js";
import {
  declaredChecks,
  ensureBuilt,
  makeProduct,
  passingVerify,
  repoRoot,
  silence,
  writeDeclaration,
  type ProductFixture
} from "./workspaceFixture.js";

export const fixtures: ProductFixture[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

export const product = (kind: "go" | "plain" = "go"): ProductFixture => {
  ensureBuilt();
  const fixture = makeProduct(kind);
  fixtures.push(fixture);
  return fixture;
};

export const installOnce = (
  fixture: ProductFixture,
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

export const uninstallOnce = (fixture: ProductFixture, overrides: Partial<Parameters<typeof uninstall>[0]> = {}) =>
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
