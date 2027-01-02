import { execFile, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * Process details read from the kernel. macOS Seatbelt refuses to run the
 * setuid `ps` under any profile, so coord could not identify its own process
 * inside Copilot's sandbox.
 *
 * macOS uses the system Perl for two sysctl reads: KERN_PROC_PID, then
 * KERN_PROCARGS2. An empty reply means there is no such process. Arguments the
 * kernel will not show are simply absent.
 */
const MACOS_READER = `
sub ctl { my $len = shift; my $name = pack("i*", @_); my $buf = "\\0" x $len; my $size = pack("Q", $len);
  return syscall(202, $name, scalar(@_), $buf, $size, 0, 0) ? undef : substr($buf, 0, unpack("Q", $size)) }
my $info = ctl(648, 1, 14, 1, $ARGV[0] + 0);
defined $info or exit 1;
binmode STDOUT;
print $info, length $info ? ctl(1048576, 1, 49, $ARGV[0] + 0) // "" : "";
`;
/** Offsets in the 648-byte kinfo_proc that KERN_PROC_PID returns. */
const KINFO = { length: 648, startSeconds: 0, startMicroseconds: 8, state: 36, pid: 40, effectiveUser: 420, group: 564 };
const MACOS_ZOMBIE = 5;

const linuxFiles = (pid: number): string[] =>
  [`/proc/${pid}/stat`, `/proc/${pid}/status`, "/proc/sys/kernel/random/boot_id", `/proc/${pid}/cmdline`];

/** A command that prints the details of one process, for running inside a sandbox. */
export const processReaderArgv = (pid: number, platform: NodeJS.Platform = process.platform): [string, ...string[]] =>
  platform === "darwin" ? ["/usr/bin/perl", "-e", MACOS_READER, String(pid)] : ["cat", ...linuxFiles(pid)];

export type ProcessDetails = {
  group: number;
  /** When the process started. It does not change with the clock. */
  birth: string;
  user: number;
  zombie: boolean;
  /** As `LC_ALL=C ps -ww -o command=` prints it, or null if it cannot be read. */
  command: string | null;
};

// Runner claims hold this text, and older versions of coord wrote it with ps.
const macosText = (text: string): string => text.replace(/[^\x20-\x7e]/g, (character) => {
  const code = character.charCodeAt(0), low = code & 127, meta = code > 127 ? "M" : "";
  if (code === 9 || code === 10 || code === 160) return `\\${code.toString(8).padStart(3, "0")}`;
  return low < 32 || low === 127 ? `${meta}^${String.fromCharCode(low ^ 64)}` : `${meta}-${String.fromCharCode(low)}`;
});
const linuxText = (text: string): string => text.replace(/\0+$/, "").replace(/[\0\n]/g, " ")
  .replace(/[\x80-\xff]/g, "?").replace(/[^\x20-\x7e?]/g, ".");

const macosCommand = (reply: Buffer): string | null => {
  if (reply.length < 4) return null;
  const count = reply.readInt32LE(0);
  // The executable path and its padding come first, the environment last.
  const fields = reply.toString("latin1", 4).replace(/^[^\0]*\0+/, "").split("\0");
  return count > 0 && fields.length > count ? macosText(fields.slice(0, count).join(" ")).trim() : null;
};

/** Undefined means there is no such process. Null means the reply cannot be trusted. */
export const parseProcess = (
  reply: Buffer, pid: number, platform: NodeJS.Platform = process.platform
): ProcessDetails | null | undefined => {
  if (reply.length === 0) return undefined;
  if (platform === "darwin") {
    if (reply.length < KINFO.length || reply.readInt32LE(KINFO.pid) !== pid) return null;
    return {
      group: reply.readInt32LE(KINFO.group),
      birth: `${reply.readBigInt64LE(KINFO.startSeconds)}.${reply.readInt32LE(KINFO.startMicroseconds)}`,
      user: reply.readUInt32LE(KINFO.effectiveUser),
      zombie: reply.readUInt8(KINFO.state) === MACOS_ZOMBIE,
      command: macosCommand(reply.subarray(KINFO.length))
    };
  }
  const text = reply.toString("latin1");
  // A process can put anything in its own name, so take the last match that fits.
  const stat = /^(\d+) \(([\s\S]{0,64})\) ([A-Za-z]) (-?\d+(?: -?\d+)+)\n/.exec(text);
  const user = /\nUid:\t\d+\t(\d+)/.exec(text);
  const boot = /\n([0-9a-f]{8}-[0-9a-f-]{27})\n/.exec(text);
  if (!stat || !user || !boot || Number(stat[1]) !== pid) return null;
  const numbers = stat[4]!.split(" ");
  const [group, ticks] = [numbers[1], numbers[18]];
  if (group === undefined || ticks === undefined) return null;
  return {
    group: Number(group),
    birth: `${boot[1]}.${ticks}`,
    user: Number(user[1]),
    zombie: stat[3] === "Z" || stat[3] === "X",
    command: linuxText(text.slice(boot.index + boot[0].length) || `[${stat[2]}]`).trim()
  };
};

const options = (timeout: number) =>
  ({ encoding: "buffer" as const, env: { LC_ALL: "C" }, timeout, maxBuffer: 4 * 1024 * 1024 });

const readLinux = (pid: number): Buffer | null => {
  try { return Buffer.concat(linuxFiles(pid).map((file) => readFileSync(file))); }
  catch (error) {
    return ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "") ? Buffer.alloc(0) : null;
  }
};

/** Null covers a missing reader, a timeout, a refusal and a reply that cannot be trusted. */
export const readProcess = (pid: number, timeout: number): ProcessDetails | null | undefined => {
  let reply: Buffer | null = null;
  if (process.platform === "linux") reply = readLinux(pid);
  else if (process.platform === "darwin") {
    const [reader, ...args] = processReaderArgv(pid);
    const result = spawnSync(reader, args, options(timeout));
    if (!result.error && result.status === 0) reply = result.stdout;
  }
  return reply && parseProcess(reply, pid);
};

/**
 * The command a runner claim is compared with. "" proves the claim's process
 * is gone or is not ours. Null proves nothing, so the claim must be kept.
 */
export const claimedCommand = (details: ProcessDetails | null | undefined, pid: number): string | null => {
  if (details === null) return null;
  if (details !== undefined) return details.zombie || details.user !== process.geteuid?.() ? "" : details.command;
  // A process that still accepts a signal is only hidden from the reader.
  try { process.kill(pid, 0); return null; }
  catch { return ""; }
};

const CLAIM_TIMEOUT_MS = 2000;
export const processCommand = (pid: number): string | null => claimedCommand(readProcess(pid, CLAIM_TIMEOUT_MS), pid);

/** The same answer for observers, which must not block the event loop on a subprocess. */
export const processCommandAsync = (pid: number): Promise<string | null> => {
  if (process.platform !== "darwin") return Promise.resolve(processCommand(pid));
  const [reader, ...args] = processReaderArgv(pid);
  return new Promise((resolve) => {
    execFile(reader, args, options(CLAIM_TIMEOUT_MS), (error, stdout) =>
      resolve(claimedCommand(error ? null : parseProcess(stdout, pid), pid)));
  });
};
