import * as childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";

/**
 * Sandbox-safe process identification without setuid `/bin/ps` (#404).
 *
 * - macOS: runs non-setuid `/usr/bin/perl` with `syscall(SYS___sysctl)` for
 *   `KERN_PROC_PID` and `KERN_PROCARGS2`, reproducing `LC_ALL=C ps -ww -o command=`
 *   byte-for-byte so pre-upgrade runner claims stay compatible.
 * - Linux: reads `/proc/<pid>/{stat,status,cmdline}` and `/proc/sys/kernel/random/boot_id`
 *   directly (zero subprocesses for runtime reads).
 */

export const CLAIM_PROBE_TIMEOUT_MS = 2_000;
export const HOOK_PROBE_TIMEOUT_MS = 1_000;
export const SANDBOX_PROBE_TIMEOUT_MS = 5_000;

const PROBE_MAX_BUFFER = 4 * 1024 * 1024;
const MAC_PERL_BIN = "/usr/bin/perl";
const MAC_SZOMB = 5;
const MAC_KINFO_PROC_SIZE = 648;

export type ProcessObservation =
  | { kind: "found"; command: string; pgid: number; start: string }
  | { kind: "absent" }
  | { kind: "other-user"; pgid: number; start: string }
  | { kind: "unreadable-args"; pgid: number; start: string }
  | { kind: "unavailable" };

export type PidPresence = "alive" | "eperm" | "missing";

export const probePidPresence = (pid: number): PidPresence => {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "missing";
    if (code === "EPERM") return "eperm";
    return "alive";
  }
};

// ------------------------------------------------------------------ macOS --

// Queries KERN_PROC_PID (648-byte struct kinfo_proc) and optionally KERN_PROCARGS2
// via SYS___sysctl (202) on macOS (arm64 & x86_64). Clean env, no modules, no setuid.
const MAC_SYSCTL_PERL = `
use strict;
use warnings;
binmode STDOUT;
my $pid = int($ARGV[0] // 0);
my $want_args = ($ARGV[1] // "1") eq "1";
exit 2 if $pid <= 0;
my $kp_mib = pack("i4", 1, 14, 1, $pid);
my $kp_buf = "\\0" x 648;
my $kp_len = pack("Q", 648);
my $kp_rc = syscall(202, $kp_mib, 4, $kp_buf, $kp_len, 0, 0);
if ($kp_rc != 0) {
  exit 1;
}
my $got = unpack("Q", $kp_len);
if ($got == 0) {
  print "MISSING\\n";
  exit 0;
}
if ($got != 648) {
  print "SHORT $got\\n";
  exit 0;
}
my $sec = unpack("q", substr($kp_buf, 0, 8));
my $usec = unpack("l", substr($kp_buf, 8, 4));
my $stat = unpack("C", substr($kp_buf, 36, 1));
my $rpid = unpack("l", substr($kp_buf, 40, 4));
my $ruid = unpack("L", substr($kp_buf, 392, 4));
my $uid = unpack("L", substr($kp_buf, 420, 4));
my $pgid = unpack("l", substr($kp_buf, 564, 4));
print "PROC $rpid $stat $ruid $uid $pgid $sec.$usec\\n";
exit 0 if !$want_args || $stat == 5 || $rpid != $pid;
my $arg_mib = pack("i3", 1, 49, $pid);
my $arg_len = pack("Q", 0);
if (syscall(202, $arg_mib, 3, 0, $arg_len, 0, 0) != 0) {
  print "NOARGS " . int($!) . "\\n";
  exit 0;
}
my $need = unpack("Q", $arg_len);
if ($need <= 0) {
  print "NOARGS 0\\n";
  exit 0;
}
my $cap = $need + 4096;
my $arg_buf = "\\0" x $cap;
$arg_len = pack("Q", $cap);
if (syscall(202, $arg_mib, 3, $arg_buf, $arg_len, 0, 0) != 0) {
  $cap = $cap * 2;
  $arg_buf = "\\0" x $cap;
  $arg_len = pack("Q", $cap);
  if (syscall(202, $arg_mib, 3, $arg_buf, $arg_len, 0, 0) != 0) {
    print "NOARGS " . int($!) . "\\n";
    exit 0;
  }
}
my $arg_got = unpack("Q", $arg_len);
print "ARGS $arg_got\\n";
print substr($arg_buf, 0, $arg_got);
`.trim();

/** Match macOS `LC_ALL=C ps -ww -o command=` byte-for-byte for bytes 1..255. */
export const escapeMacPsArg = (bytes: Uint8Array): string => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    if (b === 0x09) out += "\\011";
    else if (b === 0x0a) out += "\\012";
    else if (b < 0x20) out += `^${String.fromCharCode(b + 0x40)}`;
    else if (b <= 0x7e) out += String.fromCharCode(b);
    else if (b === 0x7f) out += "^?";
    else if (b <= 0x9f) out += `M^${String.fromCharCode((b & 0x7f) + 0x40)}`;
    else if (b === 0xa0) out += "\\240";
    else if (b <= 0xfe) out += `M-${String.fromCharCode(b & 0x7f)}`;
    else out += "M^?";
  }
  return out;
};

/** Parse strictly the `argc` argument vectors from a raw `KERN_PROCARGS2` buffer. */
export const parseMacProcArgs2 = (buf: Buffer): string | null => {
  if (buf.length < 4) return null;
  const argc = buf.readInt32LE(0);
  if (argc <= 0) return null;
  let offset = 4;
  // Skip exec_path (NUL-terminated) and trailing alignment NUL padding.
  const execEnd = buf.indexOf(0, offset);
  if (execEnd < 0) return null;
  offset = execEnd;
  while (offset < buf.length && buf[offset] === 0) offset += 1;
  const args: string[] = [];
  for (let index = 0; index < argc; index += 1) {
    if (offset >= buf.length) return null;
    const end = buf.indexOf(0, offset);
    if (end < 0) return null;
    args.push(escapeMacPsArg(buf.subarray(offset, end)));
    offset = end + 1;
  }
  return args.join(" ").trim();
};

export const parseMacProcessReply = (
  expectedPid: number,
  raw: Buffer,
  options: { myUid?: number; presence?: (pid: number) => PidPresence } = {}
): ProcessObservation => {
  const nl = raw.indexOf(0x0a);
  if (nl < 0) return { kind: "unavailable" };
  const firstLine = raw.subarray(0, nl).toString("utf8").trim();
  if (firstLine === "MISSING") {
    const state = (options.presence ?? probePidPresence)(expectedPid);
    return state === "alive" ? { kind: "unavailable" } : { kind: "absent" };
  }
  const match = /^PROC (\d+) (\d+) (\d+) (\d+) (\d+) (-?\d+\.\d+)$/.exec(firstLine);
  if (match === null) return { kind: "unavailable" };
  const rpid = Number(match[1]);
  const stat = Number(match[2]);
  const ruid = Number(match[3]);
  const uid = Number(match[4]);
  const pgid = Number(match[5]);
  const start = match[6]!;
  if (rpid !== expectedPid || !Number.isSafeInteger(pgid) || pgid <= 0) return { kind: "unavailable" };
  if (stat === MAC_SZOMB) return { kind: "absent" };
  const myUid = options.myUid ?? process.getuid?.();
  if (myUid !== undefined && uid !== myUid && ruid !== myUid) {
    return { kind: "other-user", pgid, start };
  }
  const rest = raw.subarray(nl + 1);
  if (rest.length === 0) return { kind: "unreadable-args", pgid, start };
  const nl2 = rest.indexOf(0x0a);
  if (nl2 < 0) return { kind: "unavailable" };
  const secondLine = rest.subarray(0, nl2).toString("utf8").trim();
  if (secondLine.startsWith("NOARGS ")) return { kind: "unreadable-args", pgid, start };
  const argsMatch = /^ARGS (\d+)$/.exec(secondLine);
  if (argsMatch === null) return { kind: "unavailable" };
  const expectedLen = Number(argsMatch[1]);
  const payload = rest.subarray(nl2 + 1);
  if (payload.length < expectedLen) return { kind: "unavailable" };
  const command = parseMacProcArgs2(payload.subarray(0, expectedLen));
  if (command === null || command === "") return { kind: "unreadable-args", pgid, start };
  return { kind: "found", command, pgid, start };
};

const macPerlArgs = (pid: number, wantArgs: boolean): string[] => [
  "-e", MAC_SYSCTL_PERL, String(pid), wantArgs ? "1" : "0"
];

const macCleanEnv = (): NodeJS.ProcessEnv => ({ LC_ALL: "C", PATH: "/usr/bin:/bin" });

const inspectMacSync = (pid: number, wantArgs: boolean, timeoutMs: number): ProcessObservation => {
  const result = childProcess.spawnSync(MAC_PERL_BIN, macPerlArgs(pid, wantArgs), {
    env: macCleanEnv(),
    timeout: timeoutMs,
    maxBuffer: PROBE_MAX_BUFFER
  });
  if (result.error || result.status !== 0 || !Buffer.isBuffer(result.stdout)) return { kind: "unavailable" };
  return parseMacProcessReply(pid, result.stdout);
};

const inspectMacAsync = (pid: number, wantArgs: boolean, timeoutMs: number): Promise<ProcessObservation> =>
  new Promise((resolve) => {
    childProcess.execFile(
      MAC_PERL_BIN,
      macPerlArgs(pid, wantArgs),
      { env: macCleanEnv(), encoding: "buffer", timeout: timeoutMs, maxBuffer: PROBE_MAX_BUFFER },
      (error, stdout) => {
        if (error || !Buffer.isBuffer(stdout)) {
          resolve({ kind: "unavailable" });
          return;
        }
        resolve(parseMacProcessReply(pid, stdout));
      }
    );
  });

// ------------------------------------------------------------------ Linux --

let cachedLinuxBootId: string | null | undefined;

const readLinuxBootIdSync = (): string | null => {
  if (cachedLinuxBootId !== undefined) return cachedLinuxBootId;
  try {
    const value = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    cachedLinuxBootId = value === "" ? null : value;
  } catch {
    cachedLinuxBootId = null;
  }
  return cachedLinuxBootId;
};

const readLinuxBootIdAsync = async (): Promise<string | null> => {
  if (cachedLinuxBootId !== undefined) return cachedLinuxBootId;
  try {
    const value = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
    cachedLinuxBootId = value === "" ? null : value;
  } catch {
    cachedLinuxBootId = null;
  }
  return cachedLinuxBootId;
};

/** Match Linux procps `LC_ALL=C ps -ww -o command=` escaping over `/proc/<pid>/cmdline`. */
export const escapeLinuxProcCmdline = (raw: Buffer): string => {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === 0) end -= 1;
  if (end === 0) return "";
  let out = "";
  for (let i = 0; i < end; i += 1) {
    const b = raw[i]!;
    if (b === 0x00 || b === 0x0a) out += " ";
    else if (b < 0x20 || b === 0x7f) out += ".";
    else if (b >= 0x80) out += "?";
    else out += String.fromCharCode(b);
  }
  return out.trim();
};

export const parseLinuxProcStat = (
  text: string
): { pid: number; state: string; pgid: number; startTicks: string } | null => {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close <= open) return null;
  const pid = Number(text.slice(0, open).trim());
  const fields = text.slice(close + 1).trim().split(/\s+/);
  // Field 3 = state (index 0), field 5 = pgrp (index 2), field 22 = starttime (index 19).
  if (!Number.isSafeInteger(pid) || pid <= 0 || fields.length < 20) return null;
  const state = fields[0]!;
  const pgid = Number(fields[2]);
  const startTicks = fields[19]!;
  if (!Number.isSafeInteger(pgid) || pgid <= 0 || !/^\d+$/.test(startTicks)) return null;
  return { pid, state, pgid, startTicks };
};

export const parseLinuxProcStatusUids = (text: string): { ruid: number; euid: number } | null => {
  const match = /^Uid:\s+(\d+)\s+(\d+)/m.exec(text);
  if (match === null) return null;
  return { ruid: Number(match[1]), euid: Number(match[2]) };
};

export const parseLinuxProcessFiles = (
  expectedPid: number,
  files: { stat: string; status: string; cmdline: Buffer | null; bootId: string | null },
  options: { myUid?: number } = {}
): ProcessObservation => {
  const stat = parseLinuxProcStat(files.stat);
  if (stat === null || stat.pid !== expectedPid) return { kind: "unavailable" };
  if (stat.state === "Z" || stat.state === "X") return { kind: "absent" };
  if (files.bootId === null || files.bootId === "") return { kind: "unavailable" };
  const start = `${files.bootId}:${stat.startTicks}`;
  const uids = parseLinuxProcStatusUids(files.status);
  if (uids === null) return { kind: "unavailable" };
  const myUid = options.myUid ?? process.getuid?.();
  if (myUid !== undefined && uids.euid !== myUid && uids.ruid !== myUid) {
    return { kind: "other-user", pgid: stat.pgid, start };
  }
  if (files.cmdline === null) return { kind: "unreadable-args", pgid: stat.pgid, start };
  const command = escapeLinuxProcCmdline(files.cmdline);
  if (command === "") return { kind: "unreadable-args", pgid: stat.pgid, start };
  return { kind: "found", command, pgid: stat.pgid, start };
};

const classifyLinuxReadError = (
  pid: number,
  error: unknown,
  procReadable: boolean,
  presence: (target: number) => PidPresence = probePidPresence
): ProcessObservation => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ESRCH") {
    if (!procReadable) return { kind: "unavailable" };
    return presence(pid) === "alive" ? { kind: "unavailable" } : { kind: "absent" };
  }
  if (code === "EACCES" || code === "EPERM") {
    if (!procReadable) return { kind: "unavailable" };
    const state = presence(pid);
    if (state === "missing") return { kind: "absent" };
    if (state === "eperm") return { kind: "absent" };
    return { kind: "unavailable" };
  }
  return { kind: "unavailable" };
};

const inspectLinuxSync = (pid: number, wantArgs: boolean): ProcessObservation => {
  const procReadable = (): boolean => {
    try { readFileSync("/proc/self/stat", "utf8"); return true; }
    catch { return false; }
  };
  let stat: string;
  let status: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    status = readFileSync(`/proc/${pid}/status`, "utf8");
  } catch (error) {
    return classifyLinuxReadError(pid, error, procReadable());
  }
  let cmdline: Buffer | null = null;
  if (wantArgs) {
    try { cmdline = readFileSync(`/proc/${pid}/cmdline`); }
    catch { cmdline = null; }
  }
  return parseLinuxProcessFiles(pid, { stat, status, cmdline, bootId: readLinuxBootIdSync() });
};

const inspectLinuxAsync = async (pid: number, wantArgs: boolean): Promise<ProcessObservation> => {
  const procReadable = async (): Promise<boolean> => {
    try { await readFile("/proc/self/stat", "utf8"); return true; }
    catch { return false; }
  };
  let stat: string;
  let status: string;
  try {
    [stat, status] = await Promise.all([
      readFile(`/proc/${pid}/stat`, "utf8"),
      readFile(`/proc/${pid}/status`, "utf8")
    ]);
  } catch (error) {
    return classifyLinuxReadError(pid, error, await procReadable());
  }
  let cmdline: Buffer | null = null;
  if (wantArgs) {
    try { cmdline = await readFile(`/proc/${pid}/cmdline`); }
    catch { cmdline = null; }
  }
  return parseLinuxProcessFiles(pid, { stat, status, cmdline, bootId: await readLinuxBootIdAsync() });
};

// ------------------------------------------------------------------ Public --

export const observationToCommand = (observation: ProcessObservation): string | null => {
  switch (observation.kind) {
    case "found": return observation.command;
    case "absent":
    case "other-user": return "";
    case "unreadable-args":
    case "unavailable": return null;
  }
};

export const observationToBirth = (pid: number, observation: ProcessObservation): string | undefined => {
  if (observation.kind !== "found" && observation.kind !== "unreadable-args") return undefined;
  if (observation.pgid !== pid) return undefined;
  return `${hostname()} ${observation.pgid} ${observation.start}`;
};

export const inspectProcessSync = (
  pid: number,
  options: { wantArgs?: boolean; timeoutMs?: number; platform?: NodeJS.Platform } = {}
): ProcessObservation => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { kind: "absent" };
  const platform = options.platform ?? process.platform;
  const wantArgs = options.wantArgs ?? true;
  if (platform === "darwin") return inspectMacSync(pid, wantArgs, options.timeoutMs ?? CLAIM_PROBE_TIMEOUT_MS);
  if (platform === "linux") return inspectLinuxSync(pid, wantArgs);
  return { kind: "unavailable" };
};

export const inspectProcessAsync = async (
  pid: number,
  options: { wantArgs?: boolean; timeoutMs?: number; platform?: NodeJS.Platform } = {}
): Promise<ProcessObservation> => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { kind: "absent" };
  const platform = options.platform ?? process.platform;
  const wantArgs = options.wantArgs ?? true;
  if (platform === "darwin") return inspectMacAsync(pid, wantArgs, options.timeoutMs ?? CLAIM_PROBE_TIMEOUT_MS);
  if (platform === "linux") return inspectLinuxAsync(pid, wantArgs);
  return { kind: "unavailable" };
};

/**
 * Synchronous command text for coordinator claims.
 * Returns the command string, `""` for confirmed absence/zombie/other-user,
 * or `null` when process inspection is unavailable.
 */
export const processCommandSync = (pid: number): string | null =>
  observationToCommand(inspectProcessSync(pid, { wantArgs: true, timeoutMs: CLAIM_PROBE_TIMEOUT_MS }));

/** Asynchronous command text for observers; never blocks the event loop. */
export const processCommandAsync = async (pid: number): Promise<string | null> =>
  observationToCommand(await inspectProcessAsync(pid, { wantArgs: true, timeoutMs: CLAIM_PROBE_TIMEOUT_MS }));

/** Host, process group and kernel birth stamp when `pid` leads its own process group. */
export const processBirth = (pid: number): string | undefined => {
  if (process.platform === "win32") return undefined;
  return observationToBirth(pid, inspectProcessSync(pid, { wantArgs: false, timeoutMs: HOOK_PROBE_TIMEOUT_MS }));
};

/**
 * Build the exact probe command and parser used by `checkCopilotSandboxHost`
 * to prove process identification works both outside and inside Copilot's sandbox.
 */
export type SandboxProcessProbe = {
  command: string;
  args: string[];
  parse: (stdout: Buffer) => ProcessObservation;
};

const LINUX_SANDBOX_PROBE_SCRIPT = [
  'cat /proc/sys/kernel/random/boot_id || exit 1',
  'printf "\\n---STAT---\\n"',
  'cat "/proc/$1/stat" || exit 1',
  'printf "\\n---STATUS---\\n"',
  'cat "/proc/$1/status" || exit 1',
  'printf "\\n---CMDLINE---\\n"',
  'cat "/proc/$1/cmdline" || exit 1'
].join("\n");

export const parseLinuxSandboxProbeReply = (expectedPid: number, raw: Buffer): ProcessObservation => {
  const statMarker = Buffer.from("\n---STAT---\n");
  const statusMarker = Buffer.from("\n---STATUS---\n");
  const cmdMarker = Buffer.from("\n---CMDLINE---\n");
  const statIdx = raw.indexOf(statMarker);
  const statusIdx = statIdx < 0 ? -1 : raw.indexOf(statusMarker, statIdx + statMarker.length);
  const cmdIdx = statusIdx < 0 ? -1 : raw.indexOf(cmdMarker, statusIdx + statusMarker.length);
  if (statIdx < 0 || statusIdx < 0 || cmdIdx < 0) return { kind: "unavailable" };
  const bootId = raw.subarray(0, statIdx).toString("utf8").trim();
  const stat = raw.subarray(statIdx + statMarker.length, statusIdx).toString("utf8");
  const status = raw.subarray(statusIdx + statusMarker.length, cmdIdx).toString("utf8");
  const cmdline = raw.subarray(cmdIdx + cmdMarker.length);
  return parseLinuxProcessFiles(expectedPid, { stat, status, cmdline, bootId: bootId || null });
};

export const sandboxProcessProbe = (pid: number, platform: NodeJS.Platform = process.platform): SandboxProcessProbe | null => {
  if (platform === "darwin") {
    return {
      command: MAC_PERL_BIN,
      args: macPerlArgs(pid, true),
      parse: (stdout) => parseMacProcessReply(pid, stdout)
    };
  }
  if (platform === "linux") {
    return {
      command: "/bin/sh",
      args: ["-c", LINUX_SANDBOX_PROBE_SCRIPT, "_", String(pid)],
      parse: (stdout) => parseLinuxSandboxProbeReply(pid, stdout)
    };
  }
  return null;
};

/** Exposed for focused unit tests; ensures the constant stays consistent with Darwin ABI. */
export const MAC_KINFO_PROC_BYTES = MAC_KINFO_PROC_SIZE;
