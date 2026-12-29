import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseLaunchUrl, renderLaunchHtml } from "./xtermOwnerUi.js";

export const REMOTE_START_MARKER = "coord-remote-start";
export const REMOTE_LINK_PREFIX = "coord-link:";
const REMOTE_MISSING_MARKER = "coord-remote-error:missing";

export const remoteUsage = `Usage: coord remote <ssh-host> <issue|manual> <repository>

  <ssh-host>    a host you can already reach with ssh, such as coord-aws
  <issue>       the issue number to start or join there, or 'manual'
  <repository>  the onboarded repository on that host, such as ~/work/my-app

Example: coord remote coord-aws 42 ~/work/my-app

Starts or joins the issue (or manual mode) on the remote host, opens the private
browser view over a loopback SSH tunnel, and keeps reconnecting the tunnel until
Ctrl-C. Closing coord remote leaves the coordinator and agents running.
`;

export type RemoteIo = {
  stdout: (message: string) => void;
  stderr: (message: string) => void;
  env: NodeJS.ProcessEnv;
};

export type RemoteOptions = {
  io: RemoteIo;
  signal?: AbortSignal;
  shellStartTimeoutMs?: number;
  reconnectIntervalMs?: number;
  opener?: string;
  onTunnelOpen?: (info: { host: string; port: number; pageFile: string }) => void;
};

type SpawnedResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

const runCommand = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<SpawnedResult> =>
  new Promise((resolvePromise) => {
    const child = spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const onAbort = () => {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise({ exitCode: 127, stdout, stderr: `${stderr}${err.message}` });
    });
    child.once("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise({ exitCode: code ?? 1, stdout, stderr });
    });
  });

const buildInnerPosixScript = (payload: string, includeTmuxPath: boolean): string => {
  const tmuxLines = includeTmuxPath
    ? [
        'tmux_path="$(tmux show-environment -g PATH 2>/dev/null || true)"',
        'case "$tmux_path" in PATH=*) PATH="${tmux_path#PATH=}:$PATH" ;; esac'
      ]
    : [];
  return [
    `printf '${REMOTE_START_MARKER}\\n' >&2`,
    'PATH="$HOME/.local/bin:$PATH"',
    ...tmuxLines,
    "export PATH",
    'coord_bin="$(command -v coord 2>/dev/null || true)"',
    'if [ -z "$coord_bin" ] && [ -x "$HOME/.local/bin/coord" ]; then coord_bin="$HOME/.local/bin/coord"; fi',
    `if [ -z "$coord_bin" ]; then printf '${REMOTE_MISSING_MARKER}\\n' >&2; exit 127; fi`,
    `exec "$coord_bin" remote-host '${payload}'`
  ].join("\n");
};

const shSingleQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

type RemoteInvokeOutcome = {
  started: boolean;
  timedOut: boolean;
  exitCode: number;
  stdout: string;
  rawStderr: string;
  forwardedStderr: string;
};

const invokeRemoteScript = (
  socket: string,
  host: string,
  remoteCommand: string,
  env: NodeJS.ProcessEnv,
  startTimeoutMs: number,
  onLiveStderr: (line: string) => void
): Promise<RemoteInvokeOutcome> =>
  new Promise((resolvePromise) => {
    const child = spawn("ssh", ["-S", socket, host, remoteCommand], {
      stdio: ["ignore", "pipe", "pipe"],
      env
    });

    let started = false;
    let timedOut = false;
    let stdout = "";
    let rawStderr = "";
    let forwardedStderr = "";
    let stderrPending = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const timer = setTimeout(() => {
      if (started) return;
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }, 500);
      killTimer.unref();
    }, startTimeoutMs);
    timer.unref();

    const handleStderrLine = (line: string): void => {
      const clean = line.replace(/\r$/, "");
      if (!started && clean === REMOTE_START_MARKER) {
        started = true;
        clearTimeout(timer);
        return;
      }
      if (!started) return;
      if (clean === REMOTE_MISSING_MARKER) return;
      forwardedStderr += `${clean}\n`;
      if (!/Unknown command ['"]?remote-host['"]?/i.test(clean)) {
        onLiveStderr(`${clean}\n`);
      }
    };

    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      rawStderr += chunk;
      stderrPending += chunk;
      let newline = stderrPending.indexOf("\n");
      while (newline !== -1) {
        const line = stderrPending.slice(0, newline);
        stderrPending = stderrPending.slice(newline + 1);
        handleStderrLine(line);
        newline = stderrPending.indexOf("\n");
      }
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolvePromise({
        started,
        timedOut,
        exitCode: 127,
        stdout,
        rawStderr: `${rawStderr}${err.message}`,
        forwardedStderr
      });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (stderrPending !== "") {
        handleStderrLine(stderrPending);
        stderrPending = "";
      }
      resolvePromise({
        started,
        timedOut,
        exitCode: code ?? 1,
        stdout,
        rawStderr,
        forwardedStderr
      });
    });
  });

const stripLocalHome = (repository: string, homeDir: string): string => {
  const cleanHome = homeDir.replace(/\/+$/, "");
  if (cleanHome !== "" && repository.startsWith(`${cleanHome}/`)) {
    return repository.slice(cleanHome.length + 1);
  }
  return repository;
};

export const runRemoteCommand = async (args: readonly string[], options: RemoteOptions): Promise<number> => {
  const { io } = options;
  if (args.includes("-h") || args.includes("--help")) {
    io.stdout(remoteUsage);
    return 0;
  }
  if (args.length !== 3) {
    io.stderr(remoteUsage);
    return 2;
  }
  const [host = "", key = "", rawRepository = ""] = args;
  const fail = (message: string): number => {
    io.stderr(`coord remote: ${message}\n`);
    return 1;
  };

  if (host === "" || host.startsWith("-") || /[\s\0]/.test(host)) {
    return fail(`'${host}' is not an SSH host.`);
  }
  if (key !== "manual" && !/^[1-9][0-9]*$/.test(key)) {
    return fail(`expected an issue number or 'manual', got '${key}'.`);
  }
  const home = io.env.HOME || homedir();
  const repository = stripLocalHome(rawRepository, home);
  if (repository === "" || repository.includes("\0")) {
    return fail("expected a repository path.");
  }

  const opener = options.opener ?? (process.platform === "darwin" ? "open" : "xdg-open");
  const startTimeoutMs = options.shellStartTimeoutMs ?? 20_000;
  const reconnectIntervalMs = options.reconnectIntervalMs ?? 3_000;

  const baseTmp = io.env.TMPDIR || tmpdir();
  const workDir = mkdtempSync(join(baseTmp, "coord-view."));
  chmodSync(workDir, 0o700);
  const socket = join(workDir, "ssh");

  let cleanedUp = false;
  const cleanup = async (): Promise<void> => {
    if (cleanedUp) return;
    cleanedUp = true;
    await runCommand("ssh", ["-S", socket, "-O", "exit", host], io.env).catch(() => undefined);
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  };

  const connectMaster = (extraArgs: readonly string[] = []): Promise<SpawnedResult> =>
    runCommand(
      "ssh",
      [
        "-f",
        "-N",
        "-M",
        "-S",
        socket,
        "-o",
        "ControlPersist=no",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ServerAliveInterval=10",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ExitOnForwardFailure=yes",
        ...extraArgs,
        host
      ],
      io.env
    );

  try {
    const master = await connectMaster();
    if (master.exitCode !== 0) {
      return fail(`cannot connect to ${host}; check that \`ssh ${host}\` works.`);
    }

    const payload = Buffer.from(JSON.stringify({ key, repository }), "utf8").toString("base64url");
    if (!/^[A-Za-z0-9_-]+$/.test(payload)) {
      return fail("could not encode remote request.");
    }

    const interactiveInner = buildInnerPosixScript(payload, false);
    const interactiveCmd = `exec "\${SHELL:-/bin/bash}" -lic ${shSingleQuote(interactiveInner)}`;
    let attempt = await invokeRemoteScript(socket, host, interactiveCmd, io.env, startTimeoutMs, io.stderr);
    const firstShellOutput = `${attempt.rawStderr}\n${attempt.stdout}`.trim();

    if (!attempt.started) {
      const fallbackInner = buildInnerPosixScript(payload, true);
      const fallbackCmd = `exec /bin/sh -c ${shSingleQuote(fallbackInner)}`;
      attempt = await invokeRemoteScript(socket, host, fallbackCmd, io.env, startTimeoutMs, io.stderr);
      if (!attempt.started) {
        const secondOutput = `${attempt.rawStderr}\n${attempt.stdout}`.trim();
        const combined = [firstShellOutput, secondOutput].filter(Boolean).join("\n").trim();
        const detail = combined ? `\nShell output:\n${combined}` : "";
        return fail(
          `neither the login shell nor /bin/sh reached coord on ${host}; check the shell startup files on ${host} (such as ~/.bashrc and ~/.profile).${detail}`
        );
      }
    }

    if (attempt.rawStderr.includes(REMOTE_MISSING_MARKER)) {
      return fail(
        `coord is not installed on ${host}. Install it there first (git clone <coordination-repo> && cd coordination && pnpm install --frozen-lockfile && pnpm build && ln -sf "$PWD/coord" ~/.local/bin/coord).`
      );
    }
    if (/Unknown command ['"]?remote-host['"]?/i.test(attempt.rawStderr)) {
      return fail(
        `coord on ${host} is too old for \`coord remote\`; update coord on ${host} (git pull && pnpm build in its coordination checkout) and retry.`
      );
    }

    const linkLines = attempt.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith(REMOTE_LINK_PREFIX));

    if (attempt.exitCode !== 0) {
      if (attempt.forwardedStderr.trim() === "") {
        return fail(`remote command failed on ${host} (exit ${attempt.exitCode}).`);
      }
      return 1;
    }

    if (linkLines.length === 0) {
      return fail(`no page link arrived from ${host}.`);
    }
    if (linkLines.length > 1) {
      return fail(`${host} sent multiple page links.`);
    }
    const rawUrl = linkLines[0]!.slice(REMOTE_LINK_PREFIX.length).trim();
    const parsedLink = parseLaunchUrl(rawUrl);
    if (!parsedLink) {
      return fail(`${host} sent an unexpected link.`);
    }

    const { url, port } = parsedLink;
    const tunnel = `127.0.0.1:${port}:127.0.0.1:${port}`;
    const forwarded = await runCommand("ssh", ["-S", socket, "-O", "forward", "-L", tunnel, host], io.env);
    if (forwarded.exitCode !== 0) {
      return fail(
        `cannot use port ${port} on this computer; close the other \`coord remote\` or program using port ${port} and retry.`
      );
    }

    const pageFile = join(workDir, "open.html");
    writeFileSync(pageFile, `${renderLaunchHtml(url)}\n`, { mode: 0o600 });
    const opened = await runCommand(opener, [pageFile], io.env);
    if (opened.exitCode !== 0) {
      return fail(`cannot open a browser with ${opener}.`);
    }

    io.stdout(`Tunnel open to ${host} on port ${port}. Keep this running while you use the page; Ctrl-C closes it.\n`);
    options.onTunnelOpen?.({ host, port, pageFile });

    let stopCode: number | null = null;
    const stopController = new AbortController();
    const stopWith = (code: number) => {
      if (stopCode !== null) return;
      stopCode = code;
      stopController.abort();
    };
    const onInt = () => stopWith(130);
    const onHup = () => stopWith(129);
    const onTerm = () => stopWith(143);
    const onAbort = () => stopWith(0);

    process.on("SIGINT", onInt);
    process.on("SIGHUP", onHup);
    process.on("SIGTERM", onTerm);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) stopWith(0);

    try {
      let lost = false;
      while (stopCode === null) {
        await wait(reconnectIntervalMs, undefined, { signal: stopController.signal }).catch(() => undefined);
        if (stopCode !== null) break;
        const checked = await runCommand("ssh", ["-S", socket, "-O", "check", host], io.env);
        if (checked.exitCode === 0) continue;
        if (!lost) {
          io.stdout(`Lost the connection to ${host}. Reconnecting; the page recovers by itself.\n`);
          lost = true;
        }
        rmSync(socket, { force: true });
        const reconnected = await connectMaster(["-o", "BatchMode=yes", "-L", tunnel]);
        if (reconnected.exitCode === 0) {
          io.stdout(`Reconnected to ${host}.\n`);
          lost = false;
        }
      }
      return stopCode ?? 0;
    } finally {
      process.off("SIGINT", onInt);
      process.off("SIGHUP", onHup);
      process.off("SIGTERM", onTerm);
      options.signal?.removeEventListener("abort", onAbort);
    }
  } finally {
    await cleanup();
  }
};
