import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readlinkSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git, repoRoot } from "./support/workspaceFixture.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type BootstrapFixture = {
  root: string;
  source: string;
  origin: string;
  home: string;
  fakeBin: string;
  script: string;
  brewLog: string;
  pnpmLog: string;
  env: NodeJS.ProcessEnv;
};

/** Fake tools and home only. `source` and `origin` are private paths with nothing there. */
const toolFixture = (): BootstrapFixture => {
  const root = mkdtempSync(join(tmpdir(), "coord-bootstrap-"));
  roots.push(root);
  const source = join(root, "source");
  const origin = join(root, "origin.git");
  const home = join(root, "home");
  const fakeBin = join(root, "bin");
  const pnpmLog = join(root, "pnpm.log");
  mkdirSync(home);
  mkdirSync(fakeBin);
  mkdirSync(join(home, "bin"));
  // No run, even a negative case, may read the developer's terminal or use host brew.
  const script = join(root, "bootstrap.sh");
  const original = readFileSync(join(repoRoot, "scripts/bootstrap.sh"), "utf8");
  const isolated = original.replaceAll("/dev/tty", '"$HOME/terminal"');
  expect(isolated).not.toBe(original);
  expect(isolated).not.toContain("/dev/tty");
  writeFileSync(script, isolated);
  for (const name of ["git", "dirname", "readlink", "grep"]) symlinkSync(`/usr/bin/${name}`, join(fakeBin, name));
  for (const name of ["sh", "bash", "cat", "ln", "mkdir"]) symlinkSync(`/bin/${name}`, join(fakeBin, name));
  for (const name of ["tmux", "gh"]) writeFileSync(join(fakeBin, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(fakeBin, "node"), "#!/bin/sh\necho v26.0.0\n");
  chmodSync(join(fakeBin, "node"), 0o755);
  writeFileSync(
    join(fakeBin, "pnpm"),
    "#!/bin/sh\n" +
      "cat >/dev/null\n" +
      'if [ -n "${EXPECT_NODE:-}" ]; then [ "$(node --version)" = "$EXPECT_NODE" ] || exit 42; fi\n' +
      'if [ "${1:-}" = --version ]; then echo "${BOOTSTRAP_PNPM_VERSION:-12.15.0}"; exit 0; fi\n' +
      "printf '%s\\n' \"$*\" >>\"$BOOTSTRAP_PNPM_LOG\"\n" +
      "if [ \"${1:-}\" = build ]; then mkdir -p dist; printf 'built\\n' >dist/main.js; fi\n"
  );
  chmodSync(join(fakeBin, "pnpm"), 0o755);
  return {
    root,
    source,
    origin,
    home,
    fakeBin,
    script,
    brewLog: join(home, "brew.log"),
    pnpmLog,
    env: {
      HOME: home,
      NVM_DIR: join(home, ".nvm"),
      PATH: `${fakeBin}:${join(home, "bin")}`,
      BOOTSTRAP_PNPM_LOG: pnpmLog
    }
  };
};

const fixture = (): BootstrapFixture => {
  const input = toolFixture();
  const { source, origin } = input;
  mkdirSync(source);
  execFileSync("git", ["init", "-q", "--bare", origin]);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: source });
  git(source, "config", "user.name", "Bootstrap fixture");
  git(source, "config", "user.email", "fixture@example.com");
  writeFileSync(join(source, "package.json"), "{\"name\":\"bootstrap-fixture\"}\n");
  writeFileSync(join(source, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(source, ".gitignore"), "dist/\n");
  writeFileSync(join(source, "coord"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(source, "coord"), 0o755);
  mkdirSync(join(source, "scripts/lib"), { recursive: true });
  writeFileSync(join(source, "scripts/lib/node-runtime.sh"), readFileSync(join(repoRoot, "scripts/lib/node-runtime.sh")), { mode: 0o755 });
  git(source, "add", ".gitignore", "package.json", "pnpm-lock.yaml", "coord", "scripts/lib/node-runtime.sh");
  git(source, "commit", "-qm", "initial");
  git(source, "remote", "add", "origin", origin);
  git(source, "push", "-q", "-u", "origin", "main");
  return input;
};

const bootstrap = (input: BootstrapFixture, args: readonly string[], env: NodeJS.ProcessEnv = input.env) =>
  spawnSync("/bin/sh", [input.script, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    input: "yes\n",
    env
  });

const fakeBrew = (input: BootstrapFixture, effect: string, answer = "yes") => {
  writeFileSync(join(input.home, "terminal"), answer + "\n");
  writeFileSync(join(input.fakeBin, "brew"), `#!/bin/sh
set -eu
echo "$*" >>"$HOME/brew.log"
cat >/dev/null
${effect}
`, { mode: 0o755 });
};

describe("coord bootstrap", () => {
  it("builds from a pipe when pnpm is accepted but the separate gh and tmux offer is declined", () => {
    const input = fixture();
    renameSync(join(input.fakeBin, "pnpm"), join(input.home, "pnpm"));
    for (const name of ["gh", "tmux"]) unlinkSync(join(input.fakeBin, name));
    fakeBrew(input, 'ln -s "$HOME/pnpm" "$HOME/bin/pnpm"\necho n >"$HOME/terminal"', "YeS");
    const root = join(input.root, "install");
    const result = spawnSync("/bin/sh", ["-s", "--", "--root", root, "--source", input.origin], {
      input: readFileSync(input.script), encoding: "utf8", env: input.env, timeout: 10_000
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/Run "brew install pnpm"[\s\S]*Run "brew install gh tmux"/);
    expect(readFileSync(input.brewLog, "utf8")).toBe("install pnpm\n");
    expect(existsSync(join(root, "dist/main.js"))).toBe(true);
    expect(readlinkSync(join(input.home, ".local/bin/coord"))).toBe(join(root, "coord"));
    expect(result.stdout + result.stderr).not.toContain("ready; next run");
    expect(result.stderr.trim().split("\n").at(-1)).toMatch(/missing gh tmux.*brew install gh tmux/);
  });

  it.each(["declined", "no terminal", "no brew"])("stops before cloning without a required tool (%s)", (reason) => {
    const input = toolFixture();
    const tool = reason === "no brew" ? "bash" : "pnpm";
    unlinkSync(join(input.fakeBin, tool));
    if (reason !== "no brew") fakeBrew(input, "exit 42", "n");
    if (reason === "no terminal") unlinkSync(join(input.home, "terminal"));
    const root = join(input.root, "install");
    const result = bootstrap(input, ["--root", root, "--source", input.origin]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`missing ${tool}`);
    expect(result.stderr).toContain("rerun bootstrap");
    expect(existsSync(input.brewLog)).toBe(false);
    expect(existsSync(root)).toBe(false);
  });

  it.each([0, 2])("stops if tmux remains missing after an approved install (brew exit %i)", (code) => {
    const input = toolFixture();
    unlinkSync(join(input.fakeBin, "tmux"));
    fakeBrew(input, `exit ${code}`);
    const root = join(input.root, "install");
    const result = bootstrap(input, ["--root", root, "--source", input.origin]);
    expect(result.status).toBe(1);
    expect(readFileSync(input.brewLog, "utf8")).toBe("install tmux\n");
    expect(result.stderr).toContain(code === 0 ? "still missing tmux" : "brew install tmux failed");
    expect(existsSync(root)).toBe(false);
    expect(result.stdout).not.toContain("ready; next run");
  });

  it("offers Node for an old PATH runtime and resolves the new Node even later on PATH", () => {
    const input = fixture();
    writeFileSync(join(input.fakeBin, "node"), "#!/bin/sh\necho v24.0.0\n");
    writeFileSync(join(input.home, "node"), "#!/bin/sh\necho v26.1.0\n", { mode: 0o755 });
    fakeBrew(input, 'ln -s "$HOME/node" "$HOME/bin/node"', "y");
    const result = bootstrap(input, ["--source", input.origin], { ...input.env, EXPECT_NODE: "v26.1.0" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/upgrade or link Node[\s\S]*Run "brew install node"/);
    expect(readFileSync(input.brewLog, "utf8")).toBe("install node\n");
    expect(readFileSync(input.pnpmLog, "utf8")).toContain("build");
  });

  it.each(["missing", "not executable"])("reports a checkout error without offering Node if the selector is %s", (state) => {
    const input = fixture();
    const selector = "scripts/lib/node-runtime.sh";
    if (state === "missing") git(input.source, "rm", "-q", selector);
    else git(input.source, "update-index", "--chmod=-x", selector);
    git(input.source, "commit", "-qm", "break selector");
    git(input.source, "push", "-q", "origin", "main");
    fakeBrew(input, "exit 42");
    const result = bootstrap(input, ["--source", input.origin]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/checkout.*node-runtime\.sh/);
    expect(existsSync(input.brewLog)).toBe(false);
  });

  it("stops before frozen install for the wrong effective pnpm major", () => {
    const input = fixture();
    const result = bootstrap(input, ["--source", input.origin], { ...input.env, BOOTSTRAP_PNPM_VERSION: "11.0.0" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("pnpm 12 is required");
    expect(existsSync(input.pnpmLog)).toBe(false);
  });

  it("keeps selector diagnostics out of the Node path for overrides and nvm discovery", () => {
    const input = fixture();
    const selector = join(input.source, "scripts/lib/node-runtime.sh");
    writeFileSync(selector, readFileSync(selector, "utf8").replace("#!/bin/sh", "#!/bin/sh\necho 'selector warning' >&2"));
    git(input.source, "commit", "-qam", "emit selector diagnostic");
    git(input.source, "push", "-q", "origin", "main");
    writeFileSync(join(input.fakeBin, "node"), "#!/bin/sh\necho v24.0.0\n");
    const node = join(input.home, ".nvm/versions/node/v26.10.0/bin/node");
    mkdirSync(join(node, ".."), { recursive: true });
    writeFileSync(node, "#!/bin/sh\necho v26.10.0\n", { mode: 0o755 });
    fakeBrew(input, "exit 42");
    input.env.EXPECT_NODE = "v26.10.0";
    const installRoot = join(input.root, "runtime-install");
    const args = ["--root", installRoot, "--source", input.origin, "--no-path"];
    // The first run can find this Node only through the explicit override.
    const result = bootstrap(input, args, { ...input.env, COORD_NODE: node, NVM_DIR: join(input.home, "absent") });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("selector warning");
    expect(readFileSync(input.pnpmLog, "utf8").trim().split("\n")).toEqual(["install --frozen-lockfile", "build"]);
    const discovered = bootstrap(input, args);
    expect(discovered.status, discovered.stderr).toBe(0);
    const before = readFileSync(input.pnpmLog, "utf8");
    const rejected = bootstrap(input, args, { ...input.env, COORD_NODE: join(input.fakeBin, "node") });
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain("Node >= 26");
    expect(readFileSync(input.pnpmLog, "utf8")).toBe(before);
    expect(existsSync(input.brewLog)).toBe(false);
  });

  it("honors --root over the environment, builds, owns its clone, and manages the PATH link", () => {
    const input = fixture();
    const installRoot = join(input.root, "explicit-install");
    const ignoredRoot = join(input.root, "environment-install");
    const result = bootstrap(input, ["--root", installRoot, "--source", input.origin], {
      ...input.env,
      COORD_INSTALL_ROOT: ignoredRoot
    });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(installRoot, "dist", "main.js"))).toBe(true);
    expect(existsSync(ignoredRoot)).toBe(false);
    expect(readFileSync(input.pnpmLog, "utf8").trim().split("\n")).toEqual([
      "install --frozen-lockfile",
      "build"
    ]);
    expect(readFileSync(join(installRoot, ".git", "coord-bootstrap.json"), "utf8")).toContain(
      '"ownsInstallRoot": true'
    );
    expect(readlinkSync(join(input.home, ".local", "bin", "coord"))).toBe(join(installRoot, "coord"));

    fakeBrew(input, "exit 42");
    const rerun = bootstrap(input, ["--root", installRoot, "--source", input.origin]);
    expect(rerun.status, rerun.stderr).toBe(0);
    expect(rerun.stderr).not.toContain("brew install");
    expect(existsSync(input.brewLog)).toBe(false);
    expect(git(installRoot, "status", "--porcelain")).toBe("");
  });

  it("fast-forwards a clean checkout and refuses a dirty one without moving HEAD", () => {
    const input = fixture();
    const installRoot = join(input.root, "install");
    expect(bootstrap(input, ["--root", installRoot, "--source", input.origin, "--no-path"]).status).toBe(0);

    writeFileSync(join(input.source, "version.txt"), "two\n");
    git(input.source, "add", "version.txt");
    git(input.source, "commit", "-qm", "advance");
    git(input.source, "push", "-q", "origin", "main");
    const advanced = git(input.source, "rev-parse", "HEAD");
    expect(bootstrap(input, ["--root", installRoot, "--source", input.origin, "--no-path"]).status).toBe(0);
    expect(git(installRoot, "rev-parse", "HEAD")).toBe(advanced);

    writeFileSync(join(installRoot, "dirty.txt"), "keep me\n");
    writeFileSync(join(input.source, "version.txt"), "three\n");
    git(input.source, "add", "version.txt");
    git(input.source, "commit", "-qm", "advance again");
    git(input.source, "push", "-q", "origin", "main");
    const before = git(installRoot, "rev-parse", "HEAD");
    const refused = bootstrap(input, ["--root", installRoot, "--source", input.origin, "--no-path"]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("install root is dirty");
    expect(git(installRoot, "rev-parse", "HEAD")).toBe(before);
    expect(readFileSync(join(installRoot, "dirty.txt"), "utf8")).toBe("keep me\n");
  });

  it("does not claim a pre-existing checkout and refuses foreign launchers", () => {
    const input = fixture();
    const developerRoot = join(input.root, "developer-install");
    execFileSync("git", ["clone", "-q", "--branch", "main", input.origin, developerRoot]);
    expect(bootstrap(input, ["--root", developerRoot, "--source", input.origin, "--no-path"]).status).toBe(0);
    expect(existsSync(join(developerRoot, ".git", "coord-bootstrap.json"))).toBe(false);

    const launcher = join(input.home, ".local", "bin", "coord");
    mkdirSync(join(input.home, ".local", "bin"), { recursive: true });
    symlinkSync("/foreign/coord", launcher);
    const foreign = bootstrap(input, ["--root", developerRoot, "--source", input.origin]);
    expect(foreign.status).not.toBe(0);
    expect(foreign.stderr).toContain("already exists and is not the managed link");
    expect(readlinkSync(launcher)).toBe("/foreign/coord");
  });
});
