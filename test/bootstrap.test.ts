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
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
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
  pnpmLog: string;
  brewLog: string;
  terminal: string;
  env: NodeJS.ProcessEnv;
};

/** Locate a host tool, skipping an agent clone's git shim. */
const hostTool = (name: string): string => {
  const found = (process.env.PATH ?? "").split(delimiter)
    .filter((dir) => dir !== "" && !dir.endsWith(".coord/bin"))
    .map((dir) => join(dir, name))
    .find((path) => existsSync(path));
  if (found === undefined) throw new Error(`bootstrap tests need ${name}`);
  return found;
};

const executable = (path: string, body: string): void => writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });

const fixture = (): BootstrapFixture => {
  const root = mkdtempSync(join(tmpdir(), "coord-bootstrap-"));
  roots.push(root);
  const source = join(root, "source");
  const origin = join(root, "origin.git");
  const home = join(root, "home");
  const fakeBin = join(root, "bin");
  const pnpmLog = join(root, "pnpm.log");
  const brewLog = join(root, "brew.log");
  const terminal = join(root, "terminal");
  mkdirSync(source);
  mkdirSync(home);
  mkdirSync(fakeBin);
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

  // PATH holds only these links and fakes, so the host's own tools cannot satisfy a check.
  for (const tool of ["bash", "cat", "dirname", "git", "ln", "mkdir", "readlink", "rm", "sh"]) {
    symlinkSync(hostTool(tool), join(fakeBin, tool));
  }
  for (const tool of ["gh", "tmux"]) executable(join(fakeBin, tool), "exit 0");
  executable(join(fakeBin, "node"), "echo v26.0.0");
  writeFileSync(
    join(fakeBin, "pnpm"),
    "#!/bin/sh\n" +
      "if [ \"${1:-}\" = --version ]; then echo \"${BOOTSTRAP_PNPM_VERSION:-12.15.0}\"; exit 0; fi\n" +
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
    pnpmLog,
    brewLog,
    terminal,
    env: {
      ...process.env,
      HOME: home,
      COORD_NODE: undefined,
      NVM_DIR: join(home, ".nvm"),
      PATH: fakeBin,
      BOOTSTRAP_PNPM_LOG: pnpmLog
    }
  };
};

/** Runs a copy that reads a fixture file instead of the developer's terminal, piped as `curl | sh` delivers it. */
const bootstrap = (input: BootstrapFixture, args: readonly string[], env: NodeJS.ProcessEnv = input.env) => {
  const shipped = readFileSync(join(repoRoot, "scripts", "bootstrap.sh"), "utf8");
  const script = shipped.replaceAll("/dev/tty", input.terminal);
  expect(script).not.toBe(shipped);
  expect(script).not.toContain("/dev/tty");
  return spawnSync("/bin/sh", ["-s", "--", ...args], { encoding: "utf8", env, input: script, timeout: 14_000 });
};

/** Fake Homebrew: log the request, drain stdin like a real child might, then act. */
const fakeBrew = (input: BootstrapFixture, action: string): void =>
  executable(join(input.fakeBin, "brew"), `printf '%s\\n' "$*" >>'${input.brewLog}'\ncat >/dev/null\n${action}`);

const remove = (input: BootstrapFixture, ...tools: string[]): void => {
  for (const tool of tools) rmSync(join(input.fakeBin, tool));
};

describe("coord bootstrap", () => {
  it("selects its own Node for installation and build and rejects an unsupported override before pnpm", () => {
    const input = fixture();
    fakeBrew(input, "exit 0");
    writeFileSync(input.terminal, "y\n");
    writeFileSync(join(input.fakeBin, "node"), "#!/bin/sh\necho v16.18.0\n");
    const node = join(input.home, ".nvm/versions/node/v26.10.0/bin/node");
    mkdirSync(join(node, ".."), { recursive: true });
    writeFileSync(node, "#!/bin/sh\necho v26.10.0\n", { mode: 0o755 });
    const pnpm = join(input.fakeBin, "pnpm");
    writeFileSync(pnpm, readFileSync(pnpm, "utf8").replace("printf '%s\\n'", "[ \"$(node --version)\" = v26.10.0 ] || exit 42\nprintf '%s\\n'"));
    const installRoot = join(input.root, "runtime-install");
    const result = bootstrap(input, ["--root", installRoot, "--source", input.origin, "--no-path"]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(input.pnpmLog, "utf8").trim().split("\n")).toEqual(["install --frozen-lockfile", "build"]);
    const before = readFileSync(input.pnpmLog, "utf8");
    const rejected = bootstrap(input, ["--root", installRoot, "--source", input.origin, "--no-path"], { ...input.env, COORD_NODE: join(input.fakeBin, "node") });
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

    fakeBrew(input, "exit 0");
    writeFileSync(input.terminal, "y\n");
    const rerun = bootstrap(input, ["--root", installRoot, "--source", input.origin]);
    expect(rerun.status, rerun.stderr).toBe(0);
    expect(rerun.stdout).toContain("ready; next run: coord onboard");
    expect(rerun.stderr).not.toContain("[y/N]");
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

  it("asks separately for build and runtime tools and does not claim readiness when runtime tools are declined", () => {
    const input = fixture();
    const pnpm = join(input.root, "pnpm-formula");
    renameSync(join(input.fakeBin, "pnpm"), pnpm);
    remove(input, "gh", "tmux");
    writeFileSync(input.terminal, "y\n");
    fakeBrew(input, `ln -s '${pnpm}' '${join(input.fakeBin, "pnpm")}'\nprintf 'n\\n' >'${input.terminal}'`);
    const result = bootstrap(input, ["--root", join(input.root, "install"), "--source", input.origin]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr.match(/run 'brew install [^']*' now/g)).toEqual([
      "run 'brew install pnpm' now",
      "run 'brew install gh tmux' now"
    ]);
    expect(readFileSync(input.brewLog, "utf8")).toBe("install pnpm\n");
    expect(readFileSync(input.pnpmLog, "utf8").trim().split("\n")).toEqual(["install --frozen-lockfile", "build"]);
    expect(result.stdout.trim().split("\n").at(-1)).toMatch(/missing: gh tmux; .*brew install gh tmux$/);
    expect(result.stdout).not.toContain("ready; next run");
  });

  it.each([
    { name: "a refusal", tool: "pnpm", answer: "n\n", brew: true, guidance: "run: brew install pnpm" },
    { name: "no terminal", tool: "pnpm", answer: null, brew: true, guidance: "run: brew install pnpm" },
    { name: "no Homebrew", tool: "bash", answer: "y\n", brew: false, guidance: "with your package manager" }
  ])("installs nothing and stops before cloning after $name", ({ tool, answer, brew, guidance }) => {
    const input = fixture();
    remove(input, tool);
    if (brew) fakeBrew(input, "exit 0");
    if (answer !== null) writeFileSync(input.terminal, answer);
    const installRoot = join(input.root, "install");
    const result = bootstrap(input, ["--root", installRoot, "--source", input.origin]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(guidance);
    expect(result.stderr).toContain(`cannot continue without: ${tool}.`);
    expect(result.stderr).toContain("Node 26 and pnpm 12 are required");
    expect(existsSync(input.brewLog)).toBe(false);
    expect(existsSync(installRoot)).toBe(false);
  });

  it.each([
    { name: "fails", action: "exit 7", message: "Homebrew could not install: tmux" },
    { name: "succeeds without providing the tool", action: "exit 0", message: "still not on PATH after installation: tmux" }
  ])("stops when an approved installation $name", ({ action, message }) => {
    const input = fixture();
    remove(input, "tmux");
    writeFileSync(input.terminal, "yes\n");
    fakeBrew(input, action);
    const installRoot = join(input.root, "install");
    const result = bootstrap(input, ["--root", installRoot, "--source", input.origin]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(readFileSync(input.brewLog, "utf8")).toBe("install tmux\n");
    expect(result.stdout).not.toContain("ready; next run");
    expect(existsSync(installRoot)).toBe(false);
  });

  it("offers Node when only an older one is on PATH and builds with the installed one", () => {
    const input = fixture();
    executable(join(input.fakeBin, "node"), "echo v24.22.1");
    const brewBin = join(input.root, "brew-bin");
    mkdirSync(brewBin);
    executable(join(input.root, "node-formula"), "echo v26.12.1");
    writeFileSync(input.terminal, "Y\n");
    fakeBrew(input, `ln -s '${join(input.root, "node-formula")}' '${join(brewBin, "node")}'`);
    const pnpm = join(input.fakeBin, "pnpm");
    writeFileSync(pnpm, readFileSync(pnpm, "utf8").replace("printf '%s\\n'", "[ \"$(node --version)\" = v26.12.1 ] || exit 42\nprintf '%s\\n'"));
    const result = bootstrap(input, ["--root", join(input.root, "install"), "--source", input.origin, "--no-path"], {
      ...input.env,
      PATH: `${input.fakeBin}:${brewBin}`
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("change which Node your products use");
    expect(readFileSync(input.brewLog, "utf8")).toBe("install node\n");
    expect(readFileSync(input.pnpmLog, "utf8").trim().split("\n")).toEqual(["install --frozen-lockfile", "build"]);
  });

  it.each(["missing", "not executable"])("treats a selector that is %s as a broken checkout, not a missing Node", (state) => {
    const input = fixture();
    fakeBrew(input, "exit 0");
    writeFileSync(input.terminal, "y\n");
    const selector = join(input.source, "scripts/lib/node-runtime.sh");
    if (state === "missing") rmSync(selector);
    else chmodSync(selector, 0o644);
    git(input.source, "commit", "-qam", "break selector");
    git(input.source, "push", "-q", "origin", "main");
    const result = bootstrap(input, ["--root", join(input.root, "install"), "--source", input.origin]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("checkout is incomplete");
    expect(existsSync(input.brewLog)).toBe(false);
  });

  it("rejects another pnpm major before installing dependencies", () => {
    const input = fixture();
    const result = bootstrap(input, ["--root", join(input.root, "install"), "--source", input.origin], {
      ...input.env,
      BOOTSTRAP_PNPM_VERSION: "11.10.0"
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("pnpm 12 is required");
    expect(existsSync(input.pnpmLog)).toBe(false);
  });
});
