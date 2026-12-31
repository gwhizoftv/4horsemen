import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { shellQuote } from "./agentHookSync.js";
import type { CliIo } from "./cli.js";
import { launchBrowser, linkPort, privateLaunch } from "./xtermOwnerUi.js";

export const remoteUsage = "Usage: coord remote <ssh-host> <issue|manual> <repository> [--agents <a,b,c>]\n" +
  "       coord remote <remote-name> <issue|manual> [--agents <a,b,c>] [--product <local-path>]";

function request(key: string, product: string, agents?: string) {
  if (typeof key !== "string" || !/^(manual|[1-9]\d*)$/.test(key)) throw new Error("Expected an issue number or manual.");
  if (typeof product !== "string" || !product || product.includes("\0")) throw new Error("Expected a repository on the host.");
  if (agents !== undefined && typeof agents !== "string") throw new Error("Expected a list of agents.");
  if (agents !== undefined && key === "manual") throw new Error("--agents needs an issue number. Manual mode opens every configured agent.");
  return { key, product, agents };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const decode = (word: string) => JSON.parse(Buffer.from(word, "base64url").toString());

export function remoteRequest(args: string[]) {
  if (args.length < 1 || args.length > 2 || !args.every(word => /^[\w-]+$/.test(word))) throw new Error("Invalid remote request");
  const { key, product } = decode(args[0]);
  return request(key, product, args.length === 2 ? decode(args[1]) : undefined);
}

const marker = "coord-remote-started";
const missing = "coord-remote-missing";
const install = "curl -fsSL https://raw.githubusercontent.com/gwhizoftv/4horsemen/main/scripts/bootstrap.sh | sh";

export async function remote(args: string[], io: CliIo, { agents, saved }: { agents?: string; saved?: boolean } = {}) {
  const [host, key, path] = args;
  if (args.length !== 3 || !host || /^-|\s/.test(host)) throw new Error(remoteUsage);
  const home = (io.env.HOME ?? homedir()).replace(/\/+$/, "") + "/";
  // Tilde expansion can retain the slash in HOME and add another one.
  // A leading slash in the remainder would select the server filesystem root.
  // No shell expands a saved path, so its absolute form already names the server.
  const product = !saved && home !== "/" && path.startsWith(home) ? path.slice(home.length).replace(/^\/+/, "") : path.replace(/^~\/+/, "");
  // Older servers ignore extra JSON fields but refuse a second word, so they cannot start agents left off the list.
  request(key, product, agents);
  const words = encode({ key, product }) + (agents === undefined ? "" : " " + encode(agents));
  const dir = mkdtempSync(join(tmpdir(), "coord-view-"));
  const socket = join(dir, "ssh");
  const abort = new AbortController();
  const stop = (signal: NodeJS.Signals) => abort.abort(signal);
  const signals = ["SIGINT", "SIGHUP", "SIGTERM"] as const;
  for (const signal of signals) process.on(signal, stop);
  const ssh = (args: string[], shell?: "login" | "fallback") => new Promise<{ ok: boolean; status: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn("ssh", args, { env: io.env, stdio: shell ? ["ignore", "pipe", "pipe"] : "ignore" });
    let stdout = "", stderr = "", pending = "";
    const kill = () => { child.kill("SIGKILL"); };
    const timer = shell ? setTimeout(kill, 20000) : undefined;
    let started = false;
    const report = (line: string) => {
      if (line.includes(marker)) { started = true; clearTimeout(timer); }
      // The interactive login loads the user's PATH without a controlling TTY.
      // Suppress only Bash's two startup notices, never remote-host diagnostics.
      if (shell === "login" && !started &&
          /^(?:\/\S*\/)?-?bash: (?:cannot set terminal process group \(-?\d+\): .+|no job control in this shell)$/.test(line)) return;
      if (!line.trim() || line.includes(marker) || line.includes(missing) ||
          /coord-link:|\/launch\/|[a-f0-9]{64}/i.test(line)) return;
      io.stderr(`${host}: ${line}\n`);
    };
    child.stdout?.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", chunk => {
      stderr += chunk;
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop()!;
      for (const line of lines) report(line);
    });
    if (!args.includes("exit")) abort.signal.addEventListener("abort", kill);
    child.once("error", () => { /* close follows spawn failure */ });
    child.once("close", code => {
      clearTimeout(timer);
      if (pending) report(pending);
      abort.signal.removeEventListener("abort", kill);
      resolve({ ok: code === 0, status: code, stdout, stderr });
    });
  });
  const connect = (...extra: string[]) => ssh(["-f", "-N", "-M", "-S", socket, "-o", "ControlPersist=no",
    "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3",
    "-o", "ExitOnForwardFailure=yes", ...extra, host]);
  const control = (op: string, ...extra: string[]) => ssh(["-S", socket, "-O", op, ...extra, host]);
  const run = (login: boolean) => {
    const fallback = login ? "" : 'p=$(tmux show-environment -g PATH 2>/dev/null); p=${p#PATH=}; PATH="$HOME/.local/bin:${p:+$p:}$PATH"; export PATH; ';
    // Only signal startup after lookup. Once remote-host runs, even its exit 127 must never cause a retry.
    const script = `${fallback}command -v coord >/dev/null || { echo ${missing} >&2; exit 127; }; ` +
      `echo ${marker} >&2; exec coord remote-host ${words}`;
    const command = "exec sh -c " + shellQuote(script);
    return ssh(["-S", socket, host, login ? 'exec "$SHELL" -lic ' + shellQuote(command) : command], login ? "login" : "fallback");
  };
  const connectionError = `Cannot connect to ${host}. Check that ssh ${host} works.`;
  try {
    if (!(await connect()).ok) throw new Error(connectionError);
    let result = await run(true);
    if (!result.stderr.includes(marker) && !abort.signal.aborted) result = await run(false);
    abort.signal.throwIfAborted();
    if (result.stderr.includes(missing)) throw new Error(`Install coord on ${host} with ${install}`);
    if (!result.stderr.includes(marker)) throw new Error(`Check shell startup files on ${host}. ${connectionError}`);
    const links = result.stdout.split(/\r?\n/).filter(line => line.startsWith("coord-link:"));
    if (!result.ok || !links.length) {
      if (result.status === 255) throw new Error(connectionError);
      if (result.stderr.slice(result.stderr.indexOf(marker) + marker.length).trim() &&
          !/unknown command ['"]?remote-host|invalid remote request/i.test(result.stderr)) return 1;
      throw new Error(`Cannot start coord on ${host}. Check the repository and update coord on ${host}.`);
    }
    const url = links.length === 1 && links[0].startsWith("coord-link: ") ? links[0].slice(12) : "";
    const port = linkPort(url);
    const tunnel = `127.0.0.1:${port}:127.0.0.1:${port}`;
    if (!(await control("forward", "-L", tunnel)).ok)
      throw new Error(`Cannot use port ${port} on this computer. Close the other coord remote or program using that port.`);
    const file = privateLaunch(join(dir, "open.html"), url);
    // xdg-open can stay alive for the browser's entire lifetime. Catch prompt
    // failures, but keep the tunnel responsive to interrupts and disconnects.
    const opening = launchBrowser(pathToFileURL(file).href, io.env);
    const opened = await Promise.race([
      opening,
      wait(1000, undefined, { signal: abort.signal })
    ]);
    abort.signal.throwIfAborted();
    if (opened === false) throw new Error("Cannot open a browser on this computer. Check the desktop opener.");
    if (opened === undefined) void opening.then(ok => {
      if (!ok && !abort.signal.aborted)
        io.stderr(`The browser opener exited unsuccessfully. The tunnel to ${host} is still open. If no page appeared, press Ctrl-C and run the command again.\n`);
    });
    io.stdout(`Tunnel open to ${host} on port ${port}. Ctrl-C closes the tunnel.\n`);
    let lost = false;
    while (!abort.signal.aborted) {
      await wait(3000, undefined, { signal: abort.signal });
      if ((await control("check")).ok) { lost = false; continue; }
      // An interrupted check says nothing about the master. Keep its socket for -O exit.
      abort.signal.throwIfAborted();
      if (!lost) io.stdout(`Lost the connection to ${host}. Reconnecting.\n`);
      lost = true;
      rmSync(socket, { force: true });
      if (!abort.signal.aborted && (await connect("-o", "BatchMode=yes", "-L", tunnel)).ok) {
        lost = false;
        io.stdout(`Reconnected to ${host}.\n`);
      }
    }
  } catch (error) {
    if (!abort.signal.aborted) {
      io.stderr(`coord remote (${host}): ${error instanceof Error ? error.message : "failed"}\n`);
      return 1;
    }
  } finally {
    await control("exit");
    rmSync(dir, { recursive: true, force: true });
    for (const signal of signals) process.off(signal, stop);
  }
  return abort.signal.reason === "SIGINT" ? 130 : abort.signal.reason === "SIGHUP" ? 129 : 143;
}
