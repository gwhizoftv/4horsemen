import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { shellQuote } from "./agentHookSync.js";
import { LAUNCH_LINK, launchPage } from "./xtermOwnerUi.js";

/** One word that no shell on the way can interpret. */
export const encodeRemoteTarget = (key: string, repository: string): string =>
  Buffer.from(JSON.stringify([key, repository])).toString("base64url");
export const decodeRemoteTarget = (word: string): { key: string; repository: string } => {
  try {
    const [key, repository] = JSON.parse(Buffer.from(word, "base64url").toString("utf8")) as unknown[];
    if (typeof key === "string" && typeof repository === "string") return { key, repository };
  } catch { /* Not a word from encodeRemoteTarget. */ }
  throw new Error("remote-host is started by coord remote, not by hand.");
};

const READY = "coord-remote-ready";
const COORD_MISSING = 97;
const SHELL_START_MS = 20_000;
const INSTALL = "curl -fsSL https://raw.githubusercontent.com/gwhizoftv/4horsemen/main/scripts/bootstrap.sh | sh";

// No single quote, backslash, exclamation mark or line break: these scripts are quoted for shells we do not know.
const serverScript = (word: string): string => `echo ${READY} >&2; cd; coord=$(command -v coord || echo "$HOME/.local/bin/coord"); ` +
  `[ -x "$coord" ] || exit ${COORD_MISSING}; exec "$coord" remote-host ${word}`;
/** The user's interactive login shell: Ubuntu's Bash startup file skips its PATH lines in any other. */
const throughLoginShell = (word: string): string =>
  `exec "$SHELL" -ilc ${shellQuote(`exec sh -c ${shellQuote(serverScript(word))}`)}`;
/** Without startup files, using what a running tmux server knows instead. */
const throughPlainShell = (word: string): string => `exec sh -c ${shellQuote(
  'server=$(tmux show-environment -g PATH 2>/dev/null) && PATH="${server#PATH=}:$PATH"; PATH="$HOME/.local/bin:$PATH"; export PATH; ' +
  serverScript(word))}`;

class RemoteError extends Error {}

export type RemoteOptions = {
  host: string; key: string; repository: string; env: NodeJS.ProcessEnv;
  stdout: (message: string) => void; stderr: (message: string) => void;
};

/**
 * Start or join coord on another machine and open its page here, through an SSH
 * tunnel between the two loopback addresses. The page can type into the agents'
 * terminals, so its port is never published. Ending this closes only the tunnel.
 */
export const remoteView = async ({ host, key, repository, env, stdout, stderr }: RemoteOptions): Promise<number> => {
  if (host === "" || host.startsWith("-")) throw new Error(`'${host}' is not an SSH host.`);
  if (!/^(?:manual|[1-9][0-9]*)$/.test(key)) throw new Error(`Expected an issue number or 'manual', got '${key}'.`);
  if (repository === "") throw new Error(`Name the repository on ${host}, such as ~/work/my-app.`);
  // This shell expanded ~ to this machine's home. SSH commands start in the remote home.
  const home = env.HOME ? `${env.HOME}/` : null;
  const word = encodeRemoteTarget(key, home !== null && repository.startsWith(home) ? repository.slice(home.length) : repository);

  const stop = new AbortController();
  let stopCode = 0;
  const stops = ([["SIGINT", 130], ["SIGHUP", 129], ["SIGTERM", 143]] as const)
    .map(([signal, code]) => [signal, () => { stopCode ||= code; stop.abort(); }] as const);
  for (const [signal, stopWith] of stops) process.on(signal, stopWith);

  const work = mkdtempSync(join(tmpdir(), "coord-remote-"));
  const socket = join(work, "ssh");
  /** Resolves with the exit code, or null when the program cannot be run. */
  const run = (command: string, args: readonly string[], stdio: "inherit" | "ignore"): Promise<number | null> =>
    new Promise((done, reject) => {
      const child = spawn(command, [...args], { env, stdio, signal: stop.signal });
      child.once("error", (error) => { if (stop.signal.aborted) reject(error); else done(null); });
      // The connection stays in the background with these streams, so do not wait for them to close.
      child.once("exit", (code) => done(code));
    });
  // One background connection carries the command and the tunnel, so SSH signs in
  // once. It notices a dead network in about 30 seconds.
  const connect = (stdio: "inherit" | "ignore", ...extra: string[]): Promise<number | null> => run("ssh", [
    "-f", "-N", "-M", "-S", socket, "-o", "ControlPersist=no", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10",
    "-o", "ServerAliveCountMax=3", "-o", "ExitOnForwardFailure=yes", ...extra, host], stdio);

  /** Run the server's half. What a shell prints before that half starts is kept back, because it explains only a failure. */
  const serve = (command: string): Promise<{ started: boolean; code: number | null; output: string; said: string }> =>
    new Promise((done, reject) => {
      const child = spawn("ssh", ["-S", socket, host, command], { env, stdio: ["ignore", "pipe", "pipe"], signal: stop.signal });
      let started = false;
      let output = "";
      let said = "";
      const timer = setTimeout(() => { if (!started) child.kill(); }, SHELL_START_MS);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        said += chunk;
        if (started) return stderr(chunk);
        const at = said.indexOf(`${READY}\n`);
        if (at < 0) return;
        started = true;
        said = said.slice(at + READY.length + 1);
        if (said !== "") stderr(said);
      });
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("close", (code) => { clearTimeout(timer); done({ started, code, output, said }); });
    });

  try {
    if (await connect("inherit") !== 0) throw new RemoteError(`cannot connect to ${host}. Check that ssh ${host} works, then retry.`);
    let served = await serve(throughLoginShell(word));
    if (!served.started || served.code === COORD_MISSING) {
      const first = served;
      served = await serve(throughPlainShell(word));
      if (!served.started) {
        throw new RemoteError(`cannot run a command on ${host}. Check the shell startup files of your account there. ` +
          `It said:\n${(first.said + served.said).trim() || "nothing"}`);
      }
    }
    if (served.code === COORD_MISSING) throw new RemoteError(`coord is not installed on ${host}. Install it there with:\n  ${INSTALL}`);
    if (/Unknown command remote-host/.test(served.said)) {
      throw new RemoteError(`coord on ${host} is too old for coord remote. Update it there with:\n  ${INSTALL}`);
    }
    const links = served.output.split("\n").filter((line) => line.startsWith("coord-link:")).map((line) => line.slice(11).trim());
    if (served.code !== 0 || links.length === 0) throw new RemoteError(`${host} opened no page. Fix the problem it reported above, then retry.`);
    // The link decides what this browser opens, so accept only coord's own form.
    const port = links.length === 1 ? LAUNCH_LINK.exec(links[0]!)?.[1] : undefined;
    if (port === undefined) throw new RemoteError(`${host} sent an unexpected link.`);

    // Coord checks the address the browser used, so both ends need the same port.
    const tunnel = `127.0.0.1:${port}:127.0.0.1:${port}`;
    if (await run("ssh", ["-S", socket, "-O", "forward", "-L", tunnel, host], "inherit") !== 0) {
      throw new RemoteError(`cannot use port ${port} on this computer. Close any other coord remote for ${host}, or the program using that port, then retry.`);
    }
    // A link in the browser's arguments would be visible to other users of this computer.
    const page = join(work, "open.html");
    writeFileSync(page, launchPage(links[0]!), { flag: "wx", mode: 0o600 });
    const opener = process.platform === "darwin" ? "open" : "xdg-open";
    if (await run(opener, [page], "ignore") !== 0) throw new RemoteError(`cannot open a browser on this computer with ${opener}.`);

    stdout(`Tunnel open to ${host} on port ${port}. Keep this running while you use the page. Ctrl-C closes it; coord keeps running there.\n`);
    for (let lost = false; ;) {
      await wait(3_000, undefined, { signal: stop.signal });
      if (await run("ssh", ["-S", socket, "-O", "check", host], "ignore") === 0) continue;
      if (!lost) stdout(`Lost the connection to ${host}. Reconnecting; the page recovers by itself.\n`);
      lost = true;
      rmSync(socket, { force: true });
      if (await connect("ignore", "-o", "BatchMode=yes", "-L", tunnel) !== 0) continue;
      stdout(`Reconnected to ${host}.\n`);
      lost = false;
    }
  } catch (error) {
    if (stop.signal.aborted) return stopCode;
    if (!(error instanceof RemoteError)) throw error;
    stderr(`coord remote: ${error.message}\n`);
    return 1;
  } finally {
    spawnSync("ssh", ["-S", socket, "-O", "exit", host], { env, stdio: "ignore", timeout: 5_000 });
    rmSync(work, { recursive: true, force: true });
    for (const [signal, stopWith] of stops) process.off(signal, stopWith);
  }
};
