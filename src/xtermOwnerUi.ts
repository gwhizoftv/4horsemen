import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { platform } from "node:os";
import { coordCliEntry } from "./githubAuth.js";
import { resolvesExecutable } from "./hookPolicy.js";
import { assertNoSymlink, containedPath } from "./paths.js";
import { acquireExclusiveLock } from "./state.js";

export const OWNER_UI_PROTOCOL_VERSION = 1;
export const OWNER_UI_DIR = "owner-ui";
export const OWNER_UI_PIDFILE = "daemon.json";
export const OWNER_UI_LOCK = "daemon.lock";
const CONTROL_TIMEOUT_MS = 5_000;
const START_TIMEOUT_MS = 5_000;

export type OwnerUiPidfile = {
  pid: number;
  port: number;
  instanceId: string;
  protocolVersion: number;
  token: string;
};

export type OwnerUiDaemonStatus = "stopped" | "live" | "stale" | "unavailable";

const sourceRoot = (): string => resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const ownerUiRoot = (runtimeRoot: string): string => containedPath(resolve(runtimeRoot), OWNER_UI_DIR);
export const ownerUiPidfilePath = (runtimeRoot: string): string => containedPath(ownerUiRoot(runtimeRoot), OWNER_UI_PIDFILE);

export const readOwnerUiPidfile = (runtimeRoot: string): OwnerUiPidfile | null => {
  const root = resolve(runtimeRoot);
  const path = ownerUiPidfilePath(root);
  if (!existsSync(path)) return null;
  assertNoSymlink(root, path);
  const stat = lstatSync(path);
  if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<OwnerUiPidfile>;
    if (
      typeof parsed.pid !== "number" || typeof parsed.port !== "number" ||
      typeof parsed.instanceId !== "string" || typeof parsed.token !== "string" ||
      parsed.protocolVersion !== OWNER_UI_PROTOCOL_VERSION
    ) return null;
    return parsed as OwnerUiPidfile;
  } catch {
    return null;
  }
};

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const ownerUiDaemonStatus = (runtimeRoot: string): OwnerUiDaemonStatus => {
  const record = readOwnerUiPidfile(runtimeRoot);
  if (record === null) return existsSync(ownerUiPidfilePath(runtimeRoot)) ? "stale" : "stopped";
  return processAlive(record.pid) ? "live" : "stale";
};

const requestControl = (runtimeRoot: string, body: unknown, timeoutMs = CONTROL_TIMEOUT_MS): unknown => {
  const record = readOwnerUiPidfile(runtimeRoot);
  if (record === null || !processAlive(record.pid)) throw new Error("owner UI daemon is not running");
  const result = spawnSync(process.execPath, [coordCliEntry(), "owner-ui-control", "--coord-runtime", resolve(runtimeRoot)], {
    input: JSON.stringify({ token: record.token, body }),
    encoding: "utf8",
    timeout: timeoutMs
  });
  if (result.error) throw result.error;
  if ((result.status ?? 1) !== 0) throw new Error(result.stderr.trim() || "owner UI control failed");
  return result.stdout.trim() === "" ? null : JSON.parse(result.stdout) as unknown;
};

export const controlOwnerUi = (runtimeRoot: string, body: unknown, timeoutMs = CONTROL_TIMEOUT_MS): unknown =>
  requestControl(runtimeRoot, body, timeoutMs);

const waitFor = async (predicate: () => boolean, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  return predicate();
};

export const ensureOwnerUiDaemon = async (runtimeRoot: string): Promise<OwnerUiPidfile> => {
  const root = resolve(runtimeRoot);
  mkdirSync(ownerUiRoot(root), { recursive: true, mode: 0o700 });
  assertNoSymlink(root, ownerUiRoot(root));
  const lockPath = containedPath(ownerUiRoot(root), OWNER_UI_LOCK);
  const lock = acquireExclusiveLock(lockPath);
  try {
    const existing = readOwnerUiPidfile(root);
    if (existing !== null && processAlive(existing.pid)) {
      try {
        const health = requestControl(root, { op: "health" }) as { instanceId?: string } | null;
        if (health?.instanceId === existing.instanceId) return existing;
      } catch {
        // Fall through and start a replacement without signalling the old pid.
      }
    }
    const child = spawn(process.execPath, [coordCliEntry(), "owner-ui-daemon", "--coord-runtime", root], {
      detached: true,
      stdio: "ignore"
    });
    child.unref();
    const started = await waitFor(() => {
      const record = readOwnerUiPidfile(root);
      return record !== null && processAlive(record.pid);
    }, START_TIMEOUT_MS);
    if (!started) throw new Error("owner UI daemon did not start");
    const record = readOwnerUiPidfile(root);
    if (record === null) throw new Error("owner UI daemon pidfile is missing");
    return record;
  } finally {
    closeSync(lock);
    try { unlinkSync(lockPath); } catch { /* lock already released */ }
  }
};

export const openOwnerUiBrowser = async (url: string): Promise<void> => {
  const opener = platform() === "darwin" ? "open" : "xdg-open";
  if (!resolvesExecutable(opener, process.cwd(), process.env)) {
    throw new Error(`${opener} is unavailable`);
  }
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(opener, [url], { stdio: "ignore" });
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolvePromise() : reject(new Error(`${opener} exited ${code ?? "unknown"}`)));
  });
};

export const closeOwnerUiViews = (runtimeRoot: string, group: string, session: string): void => {
  try {
    requestControl(runtimeRoot, { op: "close", group, session });
  } catch {
    // Teardown continues even if the daemon is already gone.
  }
};

export const probeOwnerUiViews = (runtimeRoot: string, titles: readonly string[]): string[] => {
  try {
    const result = requestControl(runtimeRoot, { op: "probe", titles }) as { open?: string[] } | null;
    return result?.open ?? [];
  } catch {
    return [];
  }
};

export const shutdownOwnerUiDaemon = (runtimeRoot: string): void => {
  const record = readOwnerUiPidfile(runtimeRoot);
  if (record === null) return;
  try {
    requestControl(runtimeRoot, { op: "shutdown" });
  } catch {
    // Never signal a pid from a stale file.
  }
  const path = ownerUiPidfilePath(runtimeRoot);
  const current = readOwnerUiPidfile(runtimeRoot);
  if (current?.instanceId === record.instanceId) {
    try { unlinkSync(path); } catch { /* already removed */ }
  }
};

const nodePtyRoot = (): string | null => {
  try {
    const require = createRequire(import.meta.url);
    return dirname(require.resolve("node-pty/package.json"));
  } catch {
    return null;
  }
};

export const repairNodePtyHelper = (): { repaired: boolean; warning?: string } => {
  if (platform() !== "darwin") return { repaired: false };
  const root = nodePtyRoot();
  if (root === null) return { repaired: false, warning: "node-pty is not installed" };
  const candidates = [
    join(root, "prebuilds", `darwin-${process.arch}`, "spawn-helper"),
    join(root, "build", "Release", "spawn-helper")
  ];
  const helper = candidates.find((path) => existsSync(path));
  if (helper === undefined) return { repaired: false, warning: "node-pty spawn-helper is missing" };
  const stat = lstatSync(helper);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { repaired: false, warning: "node-pty spawn-helper is not a regular owned file" };
  }
  if ((stat.mode & 0o100) !== 0) return { repaired: false };
  const temporary = `${helper}.coord-exec`;
  copyFileSync(helper, temporary);
  chmodSync(temporary, (stat.mode & 0o777) | 0o100);
  renameSync(temporary, helper);
  const confirmed = lstatSync(helper);
  if ((confirmed.mode & 0o100) === 0) return { repaired: false, warning: "node-pty spawn-helper is still not executable" };
  return { repaired: true };
};

const bindEphemeral = (): Promise<void> => new Promise((resolvePromise, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    server.close((error) => error ? reject(error) : resolvePromise());
  });
});

export type OwnerUiHostReport = {
  warnings: string[];
  daemon: OwnerUiDaemonStatus;
  pty: "ok" | "missing" | "import-failed" | "spawn-failed" | "timeout" | "skipped";
};

export const ownerUiHostWarningsSync = (runtimeRoot?: string | null): OwnerUiHostReport => {
  const warnings: string[] = [];
  const daemonEntry = coordCliEntry().replace(/main\.js$/, "xtermDaemon.js");
  if (!existsSync(daemonEntry) && !existsSync(join(sourceRoot(), "src", "xtermDaemon.ts"))) {
    warnings.push("Compiled owner UI daemon entry is missing. Rebuild the coordinator, or attach with the printed tmux commands.");
  }
  for (const asset of ["index.html", "client.js", "client.css", "themes.json"]) {
    if (!existsSync(join(sourceRoot(), "templates", "xterm", asset))) {
      warnings.push(`Owner UI asset ${asset} is missing. Reinstall the coordinator, or attach with the printed tmux commands.`);
    }
  }
  try {
    createRequire(import.meta.url).resolve("ws");
  } catch {
    warnings.push("The ws package is missing. Reinstall coordinator dependencies, or attach with the printed tmux commands.");
  }
  if (!resolvesExecutable("tmux", process.cwd(), process.env)) {
    warnings.push("tmux is unavailable. Install tmux before using the browser owner UI.");
  }
  const opener = platform() === "darwin" ? "open" : platform() === "linux" ? "xdg-open" : null;
  if (opener !== null && !resolvesExecutable(opener, process.cwd(), process.env)) {
    warnings.push(`${opener} is unavailable. The browser cannot be opened automatically; use the printed tmux commands.`);
  }
  let pty: OwnerUiHostReport["pty"] = "skipped";
  const probe = spawnSync(process.execPath, [coordCliEntry(), "owner-ui-probe"], {
    encoding: "utf8",
    timeout: 5_000
  });
  if (probe.error && "code" in probe.error && probe.error.code === "ETIMEDOUT") {
    pty = "timeout";
    warnings.push("The node-pty spawn probe timed out. Use the printed tmux commands.");
  } else if ((probe.status ?? 1) !== 0) {
    const detail = `${probe.stdout} ${probe.stderr}`.toLowerCase();
    pty = detail.includes("missing") || detail.includes("cannot find") ? "missing"
      : detail.includes("import") ? "import-failed" : "spawn-failed";
    warnings.push("node-pty could not spawn a terminal client. Install optional native support or use the printed tmux commands.");
  } else {
    pty = "ok";
  }
  const daemon = runtimeRoot ? ownerUiDaemonStatus(runtimeRoot) : "stopped";
  if (daemon === "stale") warnings.push("The owner UI daemon record is stale. The next xterm attach will replace it.");
  return { warnings, daemon, pty };
};

export const doctorOwnerUiHost = async (runtimeRoot?: string | null): Promise<OwnerUiHostReport> => {
  const report = ownerUiHostWarningsSync(runtimeRoot);
  try {
    await bindEphemeral();
  } catch {
    report.warnings.push("A loopback listener could not be bound on 127.0.0.1. Use the printed tmux commands.");
  }
  return report;
};

export const xtermAssetRoot = (): string => join(sourceRoot(), "templates", "xterm");

export const ownerUiLaunchUrl = (port: number, code: string): string =>
  `http://127.0.0.1:${port}/launch/${code}`;

export type OwnerUiRegistration = {
  id: string;
  generation: number;
  code: string;
  port: number;
};

export const registerOwnerUiSession = async (
  runtimeRoot: string,
  body: Record<string, unknown>
): Promise<OwnerUiRegistration> => {
  await ensureOwnerUiDaemon(runtimeRoot);
  const result = controlOwnerUi(runtimeRoot, { op: "register", ...body }) as OwnerUiRegistration;
  if (typeof result?.code !== "string" || typeof result.port !== "number") {
    throw new Error("owner UI registration failed");
  }
  return result;
};

export const waitForOwnerUiReady = async (
  runtimeRoot: string,
  id: string,
  timeoutMs = 5_000
): Promise<boolean> => waitFor(() => {
  try {
    const result = controlOwnerUi(runtimeRoot, { op: "ready", id }) as { acknowledged?: boolean } | null;
    return result?.acknowledged === true;
  } catch {
    return false;
  }
}, timeoutMs);

export const attachOwnerUiAgent = (runtimeRoot: string, id: string, agentId: string): string => {
  const result = controlOwnerUi(runtimeRoot, { op: "attach", id, agentId }) as { ok?: boolean; tty?: string } | null;
  if (result?.ok !== true || typeof result.tty !== "string" || result.tty === "") {
    throw new Error(`owner UI did not attach ${agentId}`);
  }
  return result.tty;
};

export const createXtermOwnerHandlers = (runtimeRoot: string): {
  opener: (launch: { agentId: string; command: string; terminalProfile: string; windowTitle: string }) => Promise<string>;
  closer: (titles: readonly string[]) => void;
  probe: (titles: readonly string[]) => string[];
} => ({
  opener: async (launch) => {
    const record = readOwnerUiPidfile(runtimeRoot);
    if (record === null) throw new Error("owner UI daemon is not running");
    const id = launch.windowTitle.split("/")[0] ?? launch.agentId;
    return attachOwnerUiAgent(runtimeRoot, id, launch.agentId);
  },
  closer: (titles) => {
    const sessions = new Set(titles.map((title) => title.split("/")[0] ?? title));
    for (const session of sessions) closeOwnerUiViews(runtimeRoot, session, session);
  },
  probe: (titles) => probeOwnerUiViews(runtimeRoot, titles)
});
