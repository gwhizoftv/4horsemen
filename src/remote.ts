import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { shellQuote } from "./agentHookSync.js";
import type { CliIo } from "./cli.js";
import type { PrimaryIdentity } from "./tmux.js";
import { launchBrowser, linkPort, privateLaunch } from "./xtermOwnerUi.js";

export const remoteUsage =
  "Usage: coord remote <ssh-host> <issue|manual> <repository> [--agents <a,b,c>]\n" +
  "   or: coord remote <remote-name> <issue|manual> [--agents <a,b,c>] [--product <path>]";

export type RemoteOptions = { agents?: string; saved?: boolean };

function request(key: unknown, product: unknown, agents?: unknown) {
  if (typeof key !== "string" || !/^(manual|[1-9]\d*)$/.test(key)) throw new Error("Expected an issue number or manual.");
  if (typeof product !== "string" || !product || product.includes("\0")) throw new Error("Expected a repository on the host.");
  if (agents !== undefined) {
    if (typeof agents !== "string" || agents.includes("\0")) throw new Error("Expected a comma-separated agent list.");
    if (key === "manual") throw new Error("--agents cannot be used with manual.");
  }
  return agents === undefined ? { key, product } : { key, product, agents };
}

export function remoteRequest(args: string[]) {
  if ((args.length !== 1 && args.length !== 2) || !args.every(arg => /^[\w-]+$/.test(arg))) {
    throw new Error("Invalid remote request");
  }
  const parsed = JSON.parse(Buffer.from(args[0]!, "base64url").toString()) as unknown;
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid remote request");
  const { key, product } = parsed as { key: unknown; product: unknown };
  const agents = args.length === 2 ? JSON.parse(Buffer.from(args[1]!, "base64url").toString()) as unknown : undefined;
  if (args.length === 2 && typeof agents !== "string") throw new Error("Invalid remote request");
  return request(key, product, agents);
}

/** The run a page was registered for. Manual mode has no saved start, and a completed run needs no session. */
export type RemoteRun = { start: string | null; primary: PrimaryIdentity | null };
export type RemoteOutcome = { code: number; text: string };
const runSchema: z.ZodType<RemoteRun> = z.object({
  start: z.string().min(1).nullable(),
  primary: z.object({
    socket: z.string().min(1), session: z.string().min(1), id: z.string().min(1), created: z.string().min(1), server: z.string().min(1)
  }).nullable()
});
const outcomeSchema: z.ZodType<RemoteOutcome> = z.object({ code: z.number().int().min(0).max(255), text: z.string() });
const decode = (word: string) => JSON.parse(Buffer.from(word, "base64url").toString()) as unknown;

export const remoteLine = (name: "coord-run" | "coord-outcome", value: RemoteRun | RemoteOutcome) =>
  `${name}: ${Buffer.from(JSON.stringify(value)).toString("base64url")}\n`;
const readLine = (stdout: string, name: "coord-run" | "coord-outcome") =>
  new RegExp(`^${name}: ([\\w-]+)\\r?$`, "m").exec(stdout)?.[1];
const readOutcome = (stdout: string) => {
  try { return outcomeSchema.parse(decode(readLine(stdout, "coord-outcome") ?? "")); }
  catch { return undefined; }
};

/** What `remote-watch` was asked to follow. */
export function watchRequest([word, run, ...extra]: string[]) {
  const { key, product } = remoteRequest([word ?? ""]);
  if (!run || !/^[\w-]+$/.test(run) || extra.length) throw new Error("Invalid remote run");
  const bound = runSchema.parse(decode(run));
  if (key === "manual" ? bound.start !== null || !bound.primary : bound.start === null) throw new Error("Invalid remote run");
  return { key: key === "manual" ? key : Number(key), product, run: bound } as const;
}

const marker = "coord-remote-started";
const missing = "coord-remote-missing";
const install = "curl -fsSL https://raw.githubusercontent.com/gwhizoftv/4horsemen/main/scripts/bootstrap.sh | sh";

export async function remote(args: string[], io: CliIo, options: RemoteOptions = {}) {
  const [host, key, path] = args;
  if (args.length !== 3 || !host || /^-|\s|\0/.test(host)) throw new Error(remoteUsage);
  const home = (io.env.HOME ?? homedir()).replace(/\/+$/, "") + "/";
  // Tilde expansion can retain the slash in HOME and add another one.
  // A leading slash in the remainder would select the server filesystem root.
  // Paths read from config.json were never shell-expanded, so only strip a leading ~/.
  const product = !options.saved && home !== "/" && path.startsWith(home)
    ? path.slice(home.length).replace(/^\/+/, "")
    : path.replace(/^~\/+/, "");
  const payload = request(key, product, options.agents);
  const word = Buffer.from(JSON.stringify({ key: payload.key, product: payload.product })).toString("base64url");
  const remoteArgs = payload.agents === undefined
    ? word
    : `${word} ${Buffer.from(JSON.stringify(payload.agents)).toString("base64url")}`;
  const dir = mkdtempSync(join(tmpdir(), "coord-view-"));
  const socket = join(dir, "ssh");
  const abort = new AbortController();
  const stop = (signal: NodeJS.Signals) => abort.abort(signal);
  const signals = ["SIGINT", "SIGHUP", "SIGTERM"] as const;
  for (const signal of signals) process.on(signal, stop);
  // A watch has its own stop signal. It prints an empty line at every check and
  // reports nothing else, so silence rather than its age ends it.
  const ssh = (args: string[], shell?: "login" | "fallback", halt?: AbortSignal) => new Promise<{ ok: boolean; status: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn("ssh", args, { env: io.env, stdio: shell ? ["ignore", "pipe", "pipe"] : "ignore" });
    let stdout = "", stderr = "", pending = "";
    const kill = () => { child.kill("SIGKILL"); };
    const timer = shell ? setTimeout(kill, 20000) : undefined;
    let started = false;
    const report = (line: string) => {
      if (halt) return;
      if (line.includes(marker)) { started = true; clearTimeout(timer); }
      // The interactive login loads the user's PATH without a controlling TTY.
      // Suppress only Bash's two startup notices, never remote-host diagnostics.
      if (shell === "login" && !started &&
          /^(?:\/\S*\/)?-?bash: (?:cannot set terminal process group \(-?\d+\): .+|no job control in this shell)$/.test(line)) return;
      if (!line.trim() || line.includes(marker) || line.includes(missing) ||
          /coord-link:|\/launch\/|[a-f0-9]{64}/i.test(line)) return;
      io.stderr(`${host}: ${line}\n`);
    };
    child.stdout?.setEncoding("utf8").on("data", chunk => {
      stdout += chunk;
      if (!halt) return;
      stdout = stdout.replace(/\n+/g, "\n");
      timer?.refresh();
    });
    child.stderr?.setEncoding("utf8").on("data", chunk => {
      stderr += chunk;
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop()!;
      for (const line of lines) report(line);
    });
    if (!args.includes("exit")) abort.signal.addEventListener("abort", kill);
    halt?.addEventListener("abort", kill);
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
  let login = true;
  const run = (command: string, halt?: AbortSignal) => {
    const fallback = login ? "" : 'p=$(tmux show-environment -g PATH 2>/dev/null); p=${p#PATH=}; PATH="$HOME/.local/bin:${p:+$p:}$PATH"; export PATH; ';
    // Only signal startup after lookup. Once remote-host runs, even its exit 127 must never cause a retry.
    const script = `${fallback}command -v coord >/dev/null || { echo ${missing} >&2; exit 127; }; ` +
      `echo ${marker} >&2; exec coord ${command}`;
    const shell = "exec sh -c " + shellQuote(script);
    // Without its master, ssh -S would connect directly. A watch must never open a connection of its own.
    return ssh(["-S", socket, ...(halt ? ["-o", "ProxyCommand=false"] : []), host,
      login ? 'exec "$SHELL" -lic ' + shellQuote(shell) : shell], login ? "login" : "fallback", halt);
  };
  let runWord: string | undefined;
  type Watch = { halt: AbortController; done: Promise<void>; result?: Awaited<ReturnType<typeof ssh>> };
  let watch = undefined as Watch | undefined;
  const follow = () => {
    if (!runWord || watch) return;
    const halt = new AbortController();
    const started: Watch = { halt, done: run(`remote-watch ${word} ${runWord}`, halt.signal)
      .then(result => { started.result = result; }) };
    watch = started;
  };
  const stopWatch = async () => {
    watch?.halt.abort();
    await watch?.done;
  };
  let ended: RemoteOutcome | undefined;
  const connectionError = `Cannot connect to ${host}. Check that ssh ${host} works.`;
  try {
    if (!(await connect()).ok) throw new Error(connectionError);
    let result = await run(`remote-host ${remoteArgs}`);
    if (!result.stderr.includes(marker) && !abort.signal.aborted) {
      login = false;
      result = await run(`remote-host ${remoteArgs}`);
    }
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
    ended = readOutcome(result.stdout);
    if (ended) return ended.code;
    // An older server sends no run, and the tunnel then stays open until Ctrl-C.
    runWord = readLine(result.stdout, "coord-run");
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
      if (!ok && !abort.signal.aborted && !ended)
        io.stderr(`The browser opener exited unsuccessfully. The tunnel to ${host} is still open. If no page appeared, press Ctrl-C and run the command again.\n`);
    });
    io.stdout(`Tunnel open to ${host} on port ${port}. Ctrl-C closes the tunnel.\n`);
    let lost = false, warned = false;
    follow();
    while (!abort.signal.aborted) {
      await wait(3000, undefined, { signal: abort.signal });
      if (watch?.result) {
        const { stdout, status } = watch.result;
        ended = readOutcome(stdout);
        if (ended) {
          io.stdout("The run has ended. Closing the connection.\n");
          // The page refreshes every two seconds. Let it show the final report.
          await wait(3000, undefined, { signal: abort.signal }).catch(() => undefined);
          return ended.code;
        }
        watch = undefined;
        // ssh exits 255 when the connection fails, and has no status when it was stopped here.
        if (!warned && status !== null && status !== 255) {
          warned = true;
          io.stderr(`Cannot read the state of the run on ${host}. Still trying. Ctrl-C closes the tunnel.\n`);
        }
      }
      if ((await control("check")).ok) { lost = false; follow(); continue; }
      // An interrupted check says nothing about the master. Keep its socket for -O exit.
      abort.signal.throwIfAborted();
      if (!lost) io.stdout(`Lost the connection to ${host}. Reconnecting.\n`);
      lost = true;
      // A watch cannot outlive its master. Keep only an outcome that it already sent.
      await stopWatch();
      if (!readOutcome(watch?.result?.stdout ?? "")) watch = undefined;
      rmSync(socket, { force: true });
      if (!abort.signal.aborted && (await connect("-o", "BatchMode=yes", "-L", tunnel)).ok) {
        lost = false;
        io.stdout(`Reconnected to ${host}.\n`);
        follow();
      }
    }
  } catch (error) {
    if (!abort.signal.aborted) {
      io.stderr(`coord remote (${host}): ${error instanceof Error ? error.message : "failed"}\n`);
      return 1;
    }
  } finally {
    await stopWatch();
    await control("exit");
    rmSync(dir, { recursive: true, force: true });
    if (ended) io.stdout(`Closed the connection to ${host}.\n${ended.text}\n`);
    for (const signal of signals) process.off(signal, stop);
  }
  return abort.signal.reason === "SIGINT" ? 130 : abort.signal.reason === "SIGHUP" ? 129 : 143;
}
