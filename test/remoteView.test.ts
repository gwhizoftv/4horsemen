import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { ensureBuilt } from "./support/workspaceFixture.js";
import { remoteLine, remoteRequest, watchRequest } from "../src/remote.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const link = `http://127.0.0.1:41234/launch/${"a".repeat(64)}`;
const product = "work/app with 'quotes' $(exit 1)";
const run = { start: "issue-42:a/2030", primary: { socket: "/tmp/tmux-1/default", session: "coord-42", id: "$1", created: "1", server: "2" } };
const outcome = { code: 3, text: "Issue 42: Needs attention\nPull request: https://github.com/example/project/pull/9" };
const live = `coord-link: ${link}\n${remoteLine("coord-run", run)}`;

// The fake master runs the actual command in an isolated "login shell".
const fixture = () => {
  const home = mkdtempSync(join(tmpdir(), "coord remote-"));
  roots.push(home);
  const bin = join(home, "bin");
  mkdirSync(bin);
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  const script = (name: string, body: string) => writeFileSync(join(bin, name), "#!/bin/bash\n" + body, { mode: 0o755 });
  script("shell", `[ "$1" = -lic ] && [ -z "$EARLY" ] || exit 2
echo noise
if [ -n "$BASH_NOISE" ]; then
  echo "bash: cannot set terminal process group (-1): Inappropriate ioctl for device" >&2
  echo "bash: no job control in this shell" >&2
  echo "bash: startup warning" >&2
fi
[ -n "$SKIP_PATH" ] || export PATH="$HOME/.local/bin:$PATH"
export STARTUP=1
exec /bin/bash -c "$2"`);
  script("ssh", `export HOME="$PWD"
echo "$*" >>"$HOME/ssh.log"
case " $* " in
  *" -O forward "*) exit "\${BUSY:-0}" ;;
  *" -O check "*)
    if [ -n "$INTERRUPT_CHECK" ]; then kill -INT "$PPID"; exec sleep 5; fi
    exit 1 ;;
  *" -O exit "*) if [ -e "$2" ]; then touch "$HOME/closed"; fi; exit 0 ;;
  *" -O "*) exit 0 ;;
  *" BatchMode=yes "*) if [ ! -f "$HOME/retried" ]; then touch "$HOME/retried"; exit 1; fi; touch "$5"; exit 0 ;;
  *" ProxyCommand=false "*) [ -e "$2" ] || exit 255 ;;
  *" -M "*) touch "$5"; exit "\${FAIL:-0}" ;;
esac
cd "$HOME" && exec /bin/bash -c "\${!#}"`);
  script("tmux", "exit 1");
  // Every step above replaces itself with the next, so a watch here is the process that coord remote started.
  script("../.local/bin/coord", `if [ "$1" = remote-watch ]; then
  echo "$2 $3" >>"$HOME/watches"
  if [ -n "$INTERRUPT_WATCH" ]; then echo $$ >"$HOME/watch.pid"; kill -INT "$PPID"; exec sleep 30; fi
  if [ ! -f "$HOME/failed" ]; then touch "$HOME/failed"; exit 2; fi
  echo; echo "$OUTCOME"; exit 0
fi
echo "$STARTUP:$1:$2\${3:+:$3}" >>"$HOME/args"
echo "$DIAGNOSTIC" >&2
if [ -n "$PROGRESS" ]; then
  for i in {1..100}; do [ -f "$HOME/seen" ] && break; sleep .02; done
  [ -f "$HOME/seen" ] || exit 1
fi
echo "$REPLY"
exit "\${STATUS:-0}"`);
  for (const name of ["open", "xdg-open"]) script(name, `[ -z "$OPEN_FAIL" ] || exit 1
echo "$*" >>"$HOME/open.log"
"${process.execPath}" -e 'const fs = require("fs"), url = new URL(process.argv[1]); if ((fs.statSync(url).mode & 511) !== 384) process.exit(1); fs.copyFileSync(url, "opened.html")' "$1" || exit 1
if [ -n "$RECONNECT" ]; then
  sleep 2
  echo exited >>"$HOME/open.log"
  exit 1
fi
if [ -n "$LINGER" ]; then
  for i in {1..150}; do [ -d "$HOME" ] || exit 0; sleep .02; done
  echo exited >>"$HOME/open.log"
fi`);
  const read = (name: string) => existsSync(join(home, name)) ? readFileSync(join(home, name), "utf8") : "";
  const run = async (env: NodeJS.ProcessEnv = {}, repository?: string, extra: string[] = []) => {
    if (env.MISSING) rmSync(join(home, ".local/bin/coord"));
    const path = repository ?? (env.SKIP_PATH ? "~/" + product : env.EXPANDED ? env.HOME + "/" + product : join(home, product));
    const child = spawn(process.execPath, [ensureBuilt(), "remote", "coord-aws", "42", path, ...extra],
      { cwd: home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: join(bin, "shell"), REPLY: "coord-link: " + link, ...env } });
    let output = "";
    child.stdout.on("data", data => {
      output += data;
      if (child.killed || env.INTERRUPT_CHECK || env.INTERRUPT_WATCH) return;
      if (output.includes(env.OUTCOME ? "The run has ended" : env.RECONNECT ? "Reconnected" : "Tunnel open")) {
        child.kill(env.LINGER || env.OUTCOME ? "SIGINT" : "SIGTERM");
      }
    });
    child.stderr.on("data", data => {
      output += data;
      if (output.includes("coord-aws: Preparing clones")) {
        if (env.INTERRUPT) child.kill("SIGINT");
        else writeFileSync(join(home, "seen"), "");
      }
    });
    const code = await Promise.race([
      new Promise<number | null>(resolve => child.once("close", resolve)),
      wait(12000, undefined, { ref: false }).then(() => { child.kill("SIGKILL"); throw new Error("Timed out"); })
    ]);
    expect(output + read("open.log") + read("ssh.log")).not.toContain("/launch/");
    return { code, output };
  };
  return { home, read, run, closed: () => existsSync(join(home, "closed")) };
};

it.each([false, true])("keeps a private loopback tunnel across noisy login or fallback (fallback %s)", async fallback => {
  const view = fixture();
  const { code, output } = await view.run(fallback ? { EARLY: "1" } : { RECONNECT: "1" }, undefined, ["--agents", "codex, claude"]);
  expect(code, output).toBe(143);
  const starts = view.read("args").trim().split("\n");
  expect(starts).toHaveLength(1);
  const args = starts[0]!.split(":");
  expect(args.slice(0, 2)).toEqual([fallback ? "" : "1", "remote-host"]);
  expect(remoteRequest(args.slice(2))).toEqual({ key: "42", product, agents: "codex, claude" });
  expect(view.read("ssh.log")).toContain("-O forward -L 127.0.0.1:41234:127.0.0.1:41234 coord-aws");
  expect(view.read("opened.html")).toContain(`0;url=${link}"`);
  expect(view.read("ssh.log")).toContain("-O exit coord-aws");
  if (!fallback) {
    // A foreground desktop opener can exit unsuccessfully after opening the page.
    expect(view.read("open.log")).toContain("exited");
    expect(output).not.toContain("Cannot open a browser");
    expect(output.match(/browser opener exited unsuccessfully/g)).toHaveLength(1);
    expect(output).toContain("If no page appeared, press Ctrl-C and run the command again");
    expect(view.read("ssh.log").match(/BatchMode=yes -L 127\.0\.0\.1:41234:127\.0\.0\.1:41234/g)).toHaveLength(2);
    expect(output.match(/Lost the connection/g)).toHaveLength(1);
  }
});

it.each(["", "1"])("shortens a slash-terminated HOME and filters only pre-launch Bash notices (expanded %s)", async expanded => {
  const view = fixture();
  const { code, output } = await view.run({ HOME: view.home + "//", EXPANDED: expanded, BASH_NOISE: "1",
    DIAGNOSTIC: "bash: no job control in this shell" });
  expect(code, output).toBe(143);
  expect(remoteRequest(view.read("args").trim().split(":").slice(2))).toEqual({ key: "42", product });
  expect(output).not.toContain("cannot set terminal process group");
  expect(output.match(/no job control in this shell/g)).toHaveLength(1);
  expect(output).toContain("coord-aws: bash: startup warning");
});

it.each(["/", ""])("preserves absolute server paths when client HOME is %j", async HOME => {
  const view = fixture();
  const repository = "/srv/repos/app";
  await view.run({ HOME, STATUS: "1" }, repository);
  expect(remoteRequest(view.read("args").trim().split(":").slice(2))).toEqual({ key: "42", product: repository });
});

it("preserves a dash-prefixed relative repository in the explicit three-argument form", async () => {
  const view = fixture();
  await view.run({ STATUS: "1" }, "--archive");
  expect(remoteRequest(view.read("args").trim().split(":").slice(2))).toEqual({ key: "42", product: "--archive" });
});

it("keeps the tunnel interruptible while the desktop opener stays in the foreground", async () => {
  const view = fixture();
  const { code, output } = await view.run({ LINGER: "1", REPLY: live, INTERRUPT_WATCH: "1" });
  expect(code, output).toBe(130);
  expect(output).toContain("Tunnel open");
  expect(() => process.kill(Number(view.read("watch.pid")), 0)).toThrow("ESRCH");
  expect(view.read("opened.html")).toContain(link);
  expect(view.read("open.log")).not.toContain("exited");
  expect(view.read("ssh.log")).toContain("-O exit coord-aws");
});

it("reports a run that ended during a drop, after one failed watch, even when Ctrl-C shortens the last wait", async () => {
  const view = fixture();
  writeFileSync(join(view.home, "retried"), ""); // Let the first reconnect succeed.
  const { code, output } = await view.run({ REPLY: live, OUTCOME: remoteLine("coord-outcome", outcome) });
  expect(code, output).toBe(outcome.code);
  expect(output.match(/Cannot read the state of the run/g)).toHaveLength(1);
  expect(output.match(/Reconnected/g)).toHaveLength(1);
  expect(output.endsWith(`Closed the connection to coord-aws.\n${outcome.text}\n`), output).toBe(true);
  const watches = view.read("watches").trim().split("\n");
  expect(watches).toHaveLength(2);
  for (const words of watches) expect(watchRequest(words.split(" "))).toEqual({ key: 42, product, run });
  expect(view.read("ssh.log").match(/-o ProxyCommand=false coord-aws/g)).toHaveLength(2);
  expect(view.closed()).toBe(true);
  expect(existsSync(/-S (\S+)\/ssh /.exec(view.read("ssh.log"))![1]!)).toBe(false);
});

it("prints the outcome of a finished run without a tunnel or a browser", async () => {
  const view = fixture();
  const { code, output } = await view.run({ REPLY: live + remoteLine("coord-outcome", outcome) });
  expect(code, output).toBe(outcome.code);
  expect(output.endsWith(outcome.text + "\n"), output).toBe(true);
  expect(view.read("ssh.log")).not.toContain("-O forward");
  expect(view.read("open.log") + view.read("watches")).toBe("");
});

it("leaves the master reachable for exit when Ctrl-C interrupts a tunnel check", async () => {
  const view = fixture();
  const { code, output } = await view.run({ INTERRUPT_CHECK: "1" });
  expect(code, output).toBe(130);
  expect(output).not.toContain("Reconnecting");
  expect(view.closed()).toBe(true);
});

it("preserves SIGINT while the host is still reporting startup progress", async () => {
  const view = fixture();
  const { code, output } = await view.run({ PROGRESS: "1", INTERRUPT: "1", DIAGNOSTIC: "Preparing clones" });
  expect(code, output).toBe(130);
  expect(view.read("ssh.log")).toContain("-O exit coord-aws");
  expect(view.read("open.log")).toBe("");
});

it("finds coord off the login PATH and streams safe server diagnostics before the link", async () => {
  const view = fixture();
  const diagnostic = ["Preparing clones", link, "coord-link: bad", "a".repeat(64), "Installing packages"].join("\n");
  const { code, output } = await view.run({ PROGRESS: "1", SKIP_PATH: "1", DIAGNOSTIC: diagnostic });
  expect(code, output).toBe(143);
  expect(output.match(/coord-aws: Preparing clones/g)).toHaveLength(1);
  expect(output).toContain("coord-aws: Installing packages");
  expect(output).not.toMatch(/coord-link:|coord-remote-started|[a-f0-9]{64}/);
  const starts = view.read("args").trim().split("\n");
  expect(starts).toHaveLength(1);
  expect(remoteRequest(starts[0]!.split(":").slice(2))).toEqual({ key: "42", product });
});

it.each([
  [{ REPLY: "coord-link: " + link.replace("127.0.0.1", "example.com") }, "Unexpected one-time link"],
  [{ REPLY: "coord-link: " + link + "\ncoord-link: " + link }, "Unexpected one-time link"],
  [{ BUSY: "1" }, "port 41234 on this computer"],
  [{ OPEN_FAIL: "1" }, "Check the desktop opener"],
  [{ FAIL: "255" }, "ssh coord-aws"],
  [{ MISSING: "1" }, "Install coord on coord-aws"],
  [{ STATUS: "127", DIAGNOSTIC: "Manual mode is active" }, "coord-aws: Manual mode is active"],
  [{ STATUS: "2", DIAGNOSTIC: "coord: Invalid remote request", REPLY: "" }, "update coord on coord-aws"],
  [{ STATUS: "2", REPLY: "" }, "update coord on coord-aws"],
  [{ STATUS: "1", DIAGNOSTIC: "Run coord onboard /path" }, "coord onboard /path"]
] as const)("opens nothing on failure %s", async (env, message) => {
  const view = fixture();
  const extra = "DIAGNOSTIC" in env && env.DIAGNOSTIC === "coord: Invalid remote request" ? ["--agents", "codex"] : [];
  const { code, output } = await view.run(env, undefined, extra);
  expect(code).toBe(1);
  expect(output).toContain(message);
  if ("STATUS" in env && env.STATUS === "127") {
    expect(view.read("args").trim().split("\n")).toHaveLength(1);
    expect(output).not.toMatch(/Install coord|update coord/);
  }
  expect(view.read("open.log")).toBe("");
});
