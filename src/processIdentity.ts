import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

type Birth = { group: number; start: string };
type Observation = { command: string | null; birth?: Birth };

// Darwin 64-bit kinfo_proc (sys/proc.h, sys/sysctl.h). Use the stock, non-setuid
// interpreter for sysctl(2). Never send the environment after argv back to Node.
const darwinReader = String.raw`
use strict;
my ($pid, $args) = @ARGV;
sub query {
  my ($key, $size) = @_;
  my $mib = pack("i*", 1, @$key);
  my $buf = "\0" x $size;
  my $len = pack("Q", $size);
  return undef if syscall(202, $mib, 1 + @$key, $buf, $len, 0, 0);
  return substr($buf, 0, unpack("Q", $len));
}
my $k = query([14, 1, $pid], 648); # KERN_PROC_PID
exit 1 unless defined $k;
if (!length $k) { print "gone"; exit }
exit 1 unless length($k) == 648;
my ($sec, $us, $state, $id, $uid, $pgid) = unpack('Ql@36C@40i@420I@564i', $k);
exit 1 unless $id == $pid;
print "$pid $uid $state $pgid $sec $us\n";
exit unless $args && $state != 5 && $uid == $>;
my $max = query([8], 4); # KERN_ARGMAX
exit unless defined $max && length($max) == 4;
my $data = query([49, $pid], unpack("I", $max)); # KERN_PROCARGS2
exit unless defined $data && length($data) >= 4;
my $argc = unpack("i", $data);
exit unless $argc > 0;
my $first = index($data, "\0", 4);
exit if $first < 0;
++$first while substr($data, $first, 1) eq "\0";
my $end = $first;
for (1 .. $argc) {
  $end = index($data, "\0", $end);
  exit if $end < 0;
  ++$end;
}
print substr($data, $first, $end - $first);
`;

const darwinArgs = (pid: number, args = true) => ["-e", darwinReader, String(pid), args ? "1" : "0"];
const options = (timeout: number) => ({ env: { LC_ALL: "C" }, timeout, killSignal: "SIGKILL" as const, maxBuffer: 4 * 1024 * 1024 });

// A successful lookup without a visible process is distinct from an
// unavailable reader. Never evict a hidden live coordinator from its claim.
function missing(pid: number): Observation {
  try { process.kill(pid, 0); }
  catch (error) {
    if (["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return { command: "" };
  }
  return { command: null };
}

// Match LC_ALL=C ps -ww -o command= so records survive a coordinator upgrade.
function darwinCommand(argv: string) {
  return argv.replaceAll("\0", " ").replace(/[^\x20-\x7e]/g, c => {
    const byte = c.charCodeAt(0), low = byte & 127;
    if ([9, 10, 160].includes(byte)) return "\\" + byte.toString(8).padStart(3, "0");
    const meta = byte > 127 ? "M" : "";
    if (low < 32 || low === 127) return meta + "^" + String.fromCharCode(low ^ 64);
    return meta + "-" + String.fromCharCode(low);
  }).trim();
}

function parseDarwinProcess(pid: number, output: Buffer): Observation {
  const data = output.toString("latin1");
  if (data === "gone") return missing(pid);
  const header = /^(\d+) (\d+) (\d+) (\d+) (\d+) (\d+)\n/.exec(data);
  if (!header || Number(header[1]) !== pid) return { command: null };
  if (Number(header[2]) !== process.getuid!() || header[3] === "5") return { command: "" };
  const group = Number(header[4]);
  if (!group || !Number(header[5]) || Number(header[6]) >= 1_000_000) return { command: null };
  const args = data.slice(header[0].length);
  return {
    command: args.endsWith("\0") ? darwinCommand(args) || null : null,
    birth: { group, start: header[5] + "." + header[6] }
  };
}

const bootPath = "/proc/sys/kernel/random/boot_id";
const procPaths = (pid: number) => [`/proc/${pid}/status`, `/proc/${pid}/stat`, bootPath, `/proc/${pid}/cmdline`];

// The comm field may contain spaces, newlines and right parentheses. Fields
// after its final delimiter start at 3 (state), with pgid at 5 and start at 22.
function linuxProcess(pid: number, status: string, stat: string, boot: string, argv: string): Observation {
  const uid = status.match(/^Uid:\s+\d+\s+(\d+)/m)?.[1];
  if (!uid || Number(status.match(/^Pid:\s+(\d+)/m)?.[1]) !== pid) return { command: null };
  const end = stat.lastIndexOf(") ");
  if (end < 0 || !stat.startsWith(`${pid} (`)) return { command: null };
  const fields = stat.slice(end + 2).trim().split(" ");
  if (Number(uid) !== process.getuid!() || ["Z", "X"].includes(fields[0])) return { command: "" };
  const group = Number(fields[2]), ticks = fields[19];
  if (!Number.isSafeInteger(group) || group <= 0 || !/^\d+$/.test(ticks ?? "")) return { command: null };
  // procps 4.0.4 (Ubuntu 24.04), read_unvectored and esc_all in the C locale.
  const command = argv.replace(/\0+$/, "").replace(/[\0\n]/g, " ")
    .replace(/[^\x20-\x7e]/g, c => c.charCodeAt(0) > 127 ? "?" : ".").trim();
  return { command: command || null, birth: boot ? { group, start: boot + ":" + ticks } : undefined };
}

function linuxFailure(pid: number, error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT" ? missing(pid).command : null;
}

export function processCommand(pid: number): string | null {
  if (process.platform === "darwin") {
    const r = childProcess.spawnSync("/usr/bin/perl", darwinArgs(pid), options(2000));
    return r.status === 0 && !r.error ? parseDarwinProcess(pid, r.stdout).command : null;
  }
  if (process.platform !== "linux") return null;
  const [status, stat,, cmd] = procPaths(pid);
  try {
    const owner = readFileSync(status, "utf8"), info = readFileSync(stat, "utf8");
    let args = "";
    try { args = readFileSync(cmd, "latin1"); } catch { /* status can still prove a stale PID */ }
    return linuxProcess(pid, owner, info, "", args).command;
  } catch (error) { return linuxFailure(pid, error); }
}

export async function observeCommand(pid: number): Promise<string | null> {
  if (process.platform === "darwin") {
    try {
      return await new Promise<string | null>(resolve => {
        childProcess.execFile("/usr/bin/perl", darwinArgs(pid), { ...options(2000), encoding: "buffer" },
          (error, stdout) => resolve(error ? null : parseDarwinProcess(pid, stdout).command));
      });
    } catch { return null; }
  }
  if (process.platform !== "linux") return null;
  const [status, stat,, cmd] = procPaths(pid);
  try {
    const [owner, info, argv] = await Promise.all([
      readFile(status, "utf8"), readFile(stat, "utf8"), readFile(cmd, "latin1").catch(() => "")
    ]);
    return linuxProcess(pid, owner, info, "", argv).command;
  } catch (error) { return linuxFailure(pid, error); }
}

export function processBirth(pid: number): Birth | undefined {
  if (process.platform === "darwin") {
    const r = childProcess.spawnSync("/usr/bin/perl", darwinArgs(pid, false), options(1000));
    return r.status === 0 && !r.error ? parseDarwinProcess(pid, r.stdout).birth : undefined;
  }
  if (process.platform !== "linux") return undefined;
  const [status, stat] = procPaths(pid);
  try {
    return linuxProcess(pid, readFileSync(status, "utf8"), readFileSync(stat, "utf8"), readFileSync(bootPath, "utf8").trim(), "").birth;
  }
  catch { return undefined; }
}

/** Ask the same kernel about the same process on both sides of the sandbox. */
export function checkSandboxIdentity(platform: NodeJS.Platform, sandbox: string[], env: NodeJS.ProcessEnv) {
  const pid = process.pid;
  const reader = platform === "darwin" ? ["/usr/bin/perl", ...darwinArgs(pid)] : ["/bin/cat", ...procPaths(pid)];
  const inspect = ([command, ...args]: string[]) => {
    const r = childProcess.spawnSync(command, args, { ...options(5000), env: { PATH: env.PATH, LC_ALL: "C" } });
    if (r.error || r.status !== 0 || !r.stdout?.length) return;
    if (platform === "darwin") return parseDarwinProcess(pid, r.stdout);
    const parts = /^([\s\S]*?\n)(\d+ \([\s\S]*?\) [A-Za-z] [\d -]+)\n([0-9a-f-]+)\n([\s\S]+)$/.exec(r.stdout.toString("latin1"));
    if (parts) return linuxProcess(pid, parts[1], parts[2], parts[3], parts[4]);
  };
  const before = inspect(reader), inside = inspect([...sandbox, ...reader]);
  if (!before?.command || !before.birth || inside?.command !== before.command ||
      inside.birth?.group !== before.birth.group || inside.birth.start !== before.birth.start) {
    const check = platform === "darwin" ? "/usr/bin/perl and Seatbelt process access" : "the bwrap /proc mount and boot ID";
    throw new Error(`Process identification is unavailable inside the Copilot sandbox. Coordinator claims and tests would fail. Check ${check}, then retry coord doctor.`);
  }
}
