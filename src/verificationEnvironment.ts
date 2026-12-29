import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";

export class NodePinError extends Error {
  constructor(readonly requirement: string, message: string) { super(message); }
}

const readPin = (file: string): string => {
  return readFileSync(file, "utf8").replace(/#.*$/gm, "").trim();
};

const remedy = (pin: string) => {
  if (!/^[a-zA-Z0-9][\w./*-]*$/.test(pin)) return "nvm install";
  return `nvm install ${pin.includes("*") ? `'${pin}'` : pin}`;
};

/** Installed launchers source nvm and run nvm use even when this Node matches. */
export function missingNodePins(clones: readonly string[], env: NodeJS.ProcessEnv, checked = new Map<string, boolean>()) {
  const nvm = env.NVM_DIR || join(env.HOME ?? "", ".nvm");
  return clones.flatMap(clone => {
    const path = join(clone, ".nvmrc");
    let pin: string;
    try {
      // The launcher follows a checkout's symlink. Reject pipes and directories before reading.
      if (!lstatSync(path, { throwIfNoEntry: false })) return [];
      if (!statSync(path).isFile()) throw new Error("expected a file");
      pin = readPin(path);
    } catch (error) {
      return [{ path, pin: "", message: `Cannot read ${path} (${error instanceof Error ? error.message : String(error)}).`,
        fix: "Provide a readable .nvmrc file with the project's Node version." }];
    }
    if (!checked.has(pin)) {
      checked.set(pin, isAbsolute(nvm) && existsSync(join(nvm, "nvm.sh")) &&
        spawnSync("bash", ["-c", '. "$NVM_DIR/nvm.sh" --no-use && nvm use'], {
          cwd: clone, env: { ...env, NVM_DIR: nvm }, timeout: 5000, stdio: "ignore"
        }).status === 0);
    }
    return checked.get(pin) ? [] : [{ path, pin, message: `Cannot select Node ${pin} required by ${path}.`,
      fix: `Check nvm at ${nvm}, then run ${remedy(pin)} in ${clone}.` }];
  });
}

export function checkLaunchPins(clones: readonly string[], env: NodeJS.ProcessEnv) {
  const missing = missingNodePins(clones, env);
  if (missing.length) throw new Error(missing.map(row => row.message + " " + row.fix).join("\n"));
}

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
  const pin = readPin(pinFile);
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
  throw new NodePinError(`node (${pin} required by .nvmrc)`, `Project requires Node ${pin} from ${pinFile}. Run ${remedy(pin)} before running checks.`);
};
