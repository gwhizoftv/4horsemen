import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";

export class NodePinError extends Error {
  constructor(readonly requirement: string, message: string) { super(message); }
}

export type MissingNodePin = {
  clone: string;
  pin: string | null;
  requirement: string;
  message: string;
  remediation: string;
};

const resolveNvmDir = (env: NodeJS.ProcessEnv): string =>
  env.NVM_DIR || join(env.HOME || homedir(), ".nvm");

/**
 * Ask what the installed agent launcher asks in each clone: if `.nvmrc` is
 * present, is `nvm.sh` available in this environment and does `nvm use`
 * succeed? Checks each distinct pin at most once per call and caches nothing
 * across calls.
 */
export const missingNodePins = (
  clones: readonly string[],
  inherited: NodeJS.ProcessEnv = process.env
): MissingNodePin[] => {
  const nvmDir = resolveNvmDir(inherited);
  const script = join(nvmDir, "nvm.sh");
  let nvmAvailable = false;
  try {
    nvmAvailable = isAbsolute(script) && existsSync(script) && statSync(script).size > 0;
  } catch {
    nvmAvailable = false;
  }

  const checked = new Map<string, boolean>();
  const missing: MissingNodePin[] = [];

  for (const clone of clones) {
    const pinFile = join(clone, ".nvmrc");
    if (!existsSync(pinFile)) continue;
    let regular = false;
    try {
      regular = lstatSync(pinFile).isFile();
    } catch {
      regular = false;
    }
    if (!regular) {
      missing.push({
        clone,
        pin: null,
        requirement: "node (regular .nvmrc required)",
        message: `Expected a regular file at ${pinFile}.`,
        remediation: `Replace ${pinFile} with a regular .nvmrc file.`
      });
      continue;
    }
    const pin = readFileSync(pinFile, "utf8").replace(/#.*$/gm, "").trim();
    const requirement = `node (${pin || "pinned"} required by .nvmrc)`;
    const installCommand = pin ? `nvm install ${pin}` : "nvm install";
    if (!pin) {
      missing.push({
        clone,
        pin: null,
        requirement,
        message: `${pinFile} does not name a Node version.`,
        remediation: `Write a Node version in ${pinFile}, then run \`${installCommand}\`.`
      });
      continue;
    }
    if (!nvmAvailable) {
      missing.push({
        clone,
        pin,
        requirement,
        message: `This clone pins Node ${pin} in .nvmrc, but nvm was not found at ${script}.`,
        remediation: `Install nvm at ${nvmDir} and run \`${installCommand}\`.`
      });
      continue;
    }
    let ok = checked.get(pin);
    if (ok === undefined) {
      const probe = spawnSync(
        "bash",
        ["-c", '. "$1" --no-use && nvm use >/dev/null', "coord-nvm", script],
        {
          cwd: clone,
          env: { ...inherited, NVM_DIR: nvmDir },
          encoding: "utf8",
          timeout: 5_000
        }
      );
      ok = probe.status === 0;
      checked.set(pin, ok);
    }
    if (!ok) {
      missing.push({
        clone,
        pin,
        requirement,
        message: `This clone pins Node ${pin} in .nvmrc, which is not installed in nvm (${nvmDir}).`,
        remediation: `Run \`${installCommand}\`.`
      });
    }
  }
  return missing;
};

/** Resolve a product pin in its own checkout. Do not mutate the coordinator's PATH. */
export const verificationEnvironment = (cwd: string, inherited: NodeJS.ProcessEnv = process.env) => {
  const env = { ...inherited };
  const pinFile = join(cwd, ".nvmrc");
  const selected = (binary: string, node: string) => ({
    env: { ...env, PATH: [dirname(binary), env.PATH].filter(Boolean).join(delimiter) }, node
  });
  if (!existsSync(pinFile)) {
    if (!existsSync(join(cwd, "package.json"))) return { env, node: process.version };
    const probe = spawnSync("node", ["--version"], { cwd, env, encoding: "utf8", timeout: 5_000 });
    if (probe.error && (probe.error as NodeJS.ErrnoException).code === "ENOENT") return selected(process.execPath, process.version);
    return { env, node: probe.status === 0 ? probe.stdout.trim() : "unavailable" };
  }
  if (!lstatSync(pinFile).isFile()) throw new NodePinError("node (regular .nvmrc required)", `Expected a regular file at ${pinFile}`);
  const pin = readFileSync(pinFile, "utf8").replace(/#.*$/gm, "").trim();
  const nvmDir = env.NVM_DIR ?? join(env.HOME ?? "", ".nvm");
  const numeric = /^v?\d+(?:\.\d+){0,2}$/.test(pin) ? `v${pin.replace(/^v/, "")}` : null;
  const matches = (node: string) => /^v\d+\.\d+\.\d+$/.test(node) &&
    (numeric === null || node === numeric || node.startsWith(`${numeric}.`));
  const version = (binary: string) => {
    const probe = spawnSync(binary, ["--version"], { cwd, env, encoding: "utf8", timeout: 5_000 });
    return probe.status === 0 ? probe.stdout.trim() : "";
  };
  if (numeric !== null) {
    if (matches(process.version)) return selected(process.execPath, process.version);
    const versions = join(nvmDir, "versions/node");
    const dirs = (env.PATH ?? "").split(delimiter).filter(isAbsolute);
    if (isAbsolute(versions) && existsSync(versions)) {
      const installed = readdirSync(versions).filter(matches).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      dirs.push(...installed.map(v => join(versions, v, "bin")));
    }
    for (const dir of new Set(dirs)) {
      const binary = join(dir, "node");
      const node = version(binary);
      if (matches(node)) return selected(binary, node);
    }
  }
  // Let nvm interpret aliases without installing anything.
  const script = join(nvmDir, "nvm.sh");
  if (isAbsolute(script) && existsSync(script)) {
    const which = spawnSync("bash", ["-c", '. "$1" --no-use && nvm which', "coord-nvm", script],
      { cwd, env, encoding: "utf8", timeout: 5_000 });
    const binary = which.stdout?.trim().split("\n").at(-1) ?? "";
    if (which.status === 0 && isAbsolute(binary)) {
      const node = version(binary);
      if (matches(node)) return selected(binary, node);
    }
  }
  const installHint = pin ? `run \`nvm install ${pin}\` to install that version` : "install that version";
  throw new NodePinError(`node (${pin} required by .nvmrc)`, `Project requires Node ${pin} from ${pinFile}; ${installHint} before running checks.`);
};
