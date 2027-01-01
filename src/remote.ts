import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { shellQuote } from "./agentHookSync.js";
import type { CliIo } from "./cli.js";
import { launchBrowser, linkPort, privateLaunch } from "./xtermOwnerUi.js";

export const remoteUsage =
  "Usage: coord remote <ssh-host> <issue|manual> <repository> [--agents <a,b,c>]\n" +
  "   or: coord remote <remote-name> <issue|manual> [--agents <a,b,c>] [--product <path>]";

export type RemoteOptions = { agents?: string; saved?: boolean };

const runSchema = z.object({
  start: z.string().regex(/^.+\/.+$/).nullable(),
  primary: z.object({
    socket: z.string().refine(path => isAbsolute(path) && !path.includes("\0")),
    session: z.string().regex(/^[^:\r\n]+$/), id: z.string().regex(/^\$\d+$/),
    created: z.string().regex(/^\d+$/), server: z.string().regex(/^\d+$/)
  }).strict().nullable()
}).strict();
export type RemoteRun = z.infer<typeof runSchema>;
const outcomeSchema = z.object({ code: z.number().int().min(0).max(255), text: z.string().min(1) });
export type RemoteOutcome = z.infer<typeof outcomeSchema>;

export const remoteLine = (name: "run" | "outcome", value: RemoteRun | RemoteOutcome) =>
  `coord-${name}: ${Buffer.from(JSON.stringify(value)).toString("base64url")}\n`;

function decodeWord(word: string) {
  if (!/^[\w-]+$/.test(word)) return;
  try { return JSON.parse(Buffer.from(word, "base64url").toString()) as unknown; }
  catch { return undefined; }
}

export function remoteRun(word: string, key: string): RemoteRun {
  const run = runSchema.safeParse(decodeWord(word)).data;
  if (!run || (key === "manual" ? run.start !== null || !run.primary : !run.start))
    throw new Error("Invalid remote run");
  return run;
}

function readWord(stdout: string, name: "run" | "outcome") {
  const prefix = "coord-" + name + ": ";
  const lines = stdout.split(/\r?\n/).filter(line => line.startsWith(prefix));
  const word = lines.length === 1 ? lines[0].slice(prefix.length) : "";
  return /^[\w-]+$/.test(word) ? word : undefined;
}

const readOutcome = (stdout: string) => outcomeSchema.safeParse(decodeWord(readWord(stdout, "outcome") ?? "")).data;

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
  type Result = { ok: boolean; status: number | null; stdout: string; stderr: string };
  const ssh = (args: string[], shell?: "login" | "fallback", watch?: AbortSignal) => new Promise<Result>(resolve => {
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
          /coord-(?:link|run|outcome):|\/launch\/|[a-f0-9]{64}/i.test(line)) return;
      io.stderr(`${host}: ${line}\n`);
    };
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      if (watch) {
        timer?.refresh();
        // SSH can batch heartbeats. Keep the line boundary, not hours of blank lines.
        if (/^[\r\n]+$/.test(chunk)) {
          if (stdout && !stdout.endsWith("\n")) stdout += "\n";
          return;
        }
      }
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", chunk => {
      if (watch) return; // Don't replay shell startup diagnostics on reconnect.
      stderr += chunk;
      const lines = (pending + chunk).split(/\r?\n/);
      pending = lines.pop()!;
      for (const line of lines) report(line);
    });
    if (!args.includes("exit")) abort.signal.addEventListener("abort", kill);
    watch?.addEventListener("abort", kill);
    child.once("error", () => { /* close follows spawn failure */ });
    child.once("close", code => {
      clearTimeout(timer);
      if (pending) report(pending);
      abort.signal.removeEventListener("abort", kill);
      watch?.removeEventListener("abort", kill);
      resolve({ ok: code === 0, status: code, stdout, stderr });
    });
  });
  const connect = (...extra: string[]) => ssh(["-f", "-N", "-M", "-S", socket, "-o", "ControlPersist=no",
    "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3",
    "-o", "ExitOnForwardFailure=yes", ...extra, host]);
  const control = (op: string, ...extra: string[]) => ssh(["-S", socket, "-O", op, ...extra, host]);
  const run = (login: boolean, watch?: { word: string; signal: AbortSignal }) => {
    const fallback = login ? "" : 'p=$(tmux show-environment -g PATH 2>/dev/null); p=${p#PATH=}; PATH="$HOME/.local/bin:${p:+$p:}$PATH"; export PATH; ';
    // Only signal startup after lookup. Once remote-host runs, even its exit 127 must never cause a retry.
    const args = watch ? `remote-watch ${word} ${watch.word}` : `remote-host ${remoteArgs}`;
    const script = `${fallback}command -v coord >/dev/null || { echo ${missing} >&2; exit 127; }; ` +
      `echo ${marker} >&2; exec coord ${args}`;
    const command = "exec sh -c " + shellQuote(script);
    // Without the master, -S alone can silently start a separate connection.
    const options = watch ? ["-o", "ProxyCommand=false"] : [];
    return ssh(["-S", socket, ...options, host, login ? 'exec "$SHELL" -lic ' + shellQuote(command) : command],
      login ? "login" : "fallback", watch?.signal);
  };
  let watch: { controller: AbortController; done: Promise<Result> } | undefined;
  let received: Result | undefined;
  let ended: RemoteOutcome | undefined;
  const stopWatch = async () => {
    if (!watch) return;
    watch.controller.abort();
    const reply = await watch.done;
    watch = undefined;
    received = undefined;
    return reply;
  };
  const connectionError = `Cannot connect to ${host}. Check that ssh ${host} works.`;
  try {
    if (!(await connect()).ok) throw new Error(connectionError);
    let result = await run(true);
    const login = result.stderr.includes(marker);
    if (!login && !abort.signal.aborted) result = await run(false);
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
    const runWord = readWord(result.stdout, "run");
    if (runWord) {
      ended = readOutcome(result.stdout);
      if (ended) return ended.code;
    }
    const follow = () => {
      if (!runWord || watch || abort.signal.aborted) return;
      const controller = new AbortController();
      const done = run(login, { word: runWord, signal: controller.signal });
      void done.then(reply => { received = reply; });
      watch = { controller, done };
    };
    const finish = async (outcome: RemoteOutcome) => {
      ended = outcome;
      io.stdout("The run has ended. Closing the connection.\n");
      // Allow one final page refresh. An interrupt here just skips the delay.
      await wait(3000, undefined, { signal: abort.signal }).catch(() => undefined);
      return outcome.code;
    };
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
      const seen = received;
      if (seen) {
        watch = undefined;
        received = undefined;
        const outcome = readOutcome(seen.stdout);
        if (outcome) return await finish(outcome);
        if (!warned && seen.status !== null && seen.status !== 255) {
          io.stderr(`Cannot read the run's state on ${host}. Still trying. Ctrl-C closes the tunnel.\n`);
          warned = true;
        }
      }
      if ((await control("check")).ok) { lost = false; follow(); continue; }
      // Preserve a reply delivered during the check, even if Ctrl-C interrupts shutdown.
      const previous = await stopWatch();
      const outcome = previous && readOutcome(previous.stdout);
      if (outcome) return await finish(outcome);
      // An interrupted check says nothing about the master. Keep its socket for -O exit.
      abort.signal.throwIfAborted();
      if (!lost) io.stdout(`Lost the connection to ${host}. Reconnecting.\n`);
      lost = true;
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
    try {
      await stopWatch();
      await control("exit");
      rmSync(dir, { recursive: true, force: true });
      if (ended) io.stdout(`Closed the connection to ${host}.\n${ended.text}\n`);
    } finally {
      for (const signal of signals) process.off(signal, stop);
    }
  }
  return abort.signal.reason === "SIGINT" ? 130 : abort.signal.reason === "SIGHUP" ? 129 : 143;
}
