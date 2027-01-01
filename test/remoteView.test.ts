import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { ensureBuilt } from "./support/workspaceFixture.js";
import { remoteLine, remoteRequest } from "../src/remote.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const link = `http://127.0.0.1:41234/launch/${"a".repeat(64)}`;
const product = "work/app with 'quotes' $(exit 1)";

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
    if [ -n "$CHECK_DROP_ONCE" ] && [ ! -f "$HOME/dropped-once" ]; then
      touch "$HOME/dropped-once"
      exit 1
    fi
    if [ -n "$HEALTHY_CHECK" ] || [ -f "$HOME/dropped-once" ]; then exit 0; fi
    exit 1 ;;
  *" -O exit "*) if [ -e "$2" ]; then touch "$HOME/closed"; fi; exit 0 ;;
  *" -O "*) exit 0 ;;
  *" BatchMode=yes "*)
    if [ -z "$RECONNECT_FAST" ] && [ ! -f "$HOME/retried" ]; then touch "$HOME/retried"; exit 1; fi
    touch "$5"
    exit 0 ;;
  *" -M "*)
    touch "$5"
    dirname "$5" >"$HOME/socket-dir"
    exit "\${FAIL:-0}" ;;
  *" ProxyCommand=false "*)
    [ -e "$2" ] || exit 255 ;;
esac
cd "$HOME" && exec /bin/bash -c "\${!#}"`);
  script("tmux", "exit 1");
  script("../.local/bin/coord", `if [ "$1" = "remote-watch" ]; then
  echo "$STARTUP:$1:$2:$3" >>"$HOME/watch-args"
  if [ -n "$WATCH_HOLD" ]; then
    echo "$$" >"$HOME/watch.pid"
    while :; do
      echo ""
      sleep .05
    done
  fi
  if [ -n "$WATCH_FAIL_ONCE" ] && [ ! -f "$HOME/watch-failed" ]; then
    touch "$HOME/watch-failed"
    exit 2
  fi
  if [ -n "$WATCH_WAIT_RECONNECT" ] && [ ! -f "$HOME/dropped-once" ]; then
    echo ""
    sleep 5
    exit 255
  fi
  printf '%s' "$WATCH_OUTCOME"
  exit 0
fi
echo "$STARTUP:$1:$2\${3:+:$3}" >>"$HOME/args"
echo "$DIAGNOSTIC" >&2
if [ -n "$PROGRESS" ]; then
  for i in {1..100}; do [ -f "$HOME/seen" ] && break; sleep .02; done
  [ -f "$HOME/seen" ] || exit 1
fi
printf '%s\n' "$REPLY"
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
    let signalled = false;
    child.stdout.on("data", data => {
      output += data;
      if (env.INTERRUPT_FINAL_WAIT && !signalled && output.includes("The run has ended.")) {
        signalled = true;
        child.kill("SIGINT");
      } else if (!env.NATURAL_EXIT && !env.INTERRUPT_CHECK && !signalled && output.includes(env.RECONNECT ? "Reconnected" : "Tunnel open")) {
        signalled = true;
        child.kill(env.LINGER ? "SIGINT" : "SIGTERM");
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

it("keeps the tunnel interruptible while the desktop opener and remote watch stay active", async () => {
  const view = fixture();
  const runLine = remoteLine("coord-run", { start: "issue-42:a/1", primary: { session: "coord-42", socket: "/tmp/t", id: "$1", created: "1", server: "2" } });
  const { code, output } = await view.run({ LINGER: "1", WATCH_HOLD: "1", REPLY: `coord-link: ${link}\n${runLine.trimEnd()}` });
  expect(code, output).toBe(130);
  expect(output).toContain("Tunnel open");
  expect(view.read("opened.html")).toContain(link);
  expect(view.read("open.log")).not.toContain("exited");
  expect(view.read("ssh.log")).toContain("-O exit coord-aws");
  const pidText = view.read("watch.pid").trim();
  if (pidText) {
    const pid = Number(pidText);
    const alive = () => {
      try { process.kill(pid, 0); return true; }
      catch { return false; }
    };
    await expect.poll(alive, { timeout: 2000 }).toBe(false);
  }
  const socketDir = view.read("socket-dir").trim();
  expect(socketDir).toBeTruthy();
  expect(existsSync(socketDir)).toBe(false);
});

it("retries a failed watch across a dropped connection, reports the outcome on reconnect, and honors outcome code on Ctrl-C during final wait", async () => {
  const view = fixture();
  const run = { start: "issue-42:abc/1", primary: { session: "coord-42", socket: "/tmp/tmux-r", id: "$1", created: "10", server: "20" } };
  const runWord = Buffer.from(JSON.stringify(run)).toString("base64url");
  const outcome = remoteLine("coord-outcome", {
    code: 0,
    text: "Issue 42: Complete\nPull request: https://github.com/example/app/pull/42"
  });
  const { code, output } = await view.run({
    NATURAL_EXIT: "1",
    INTERRUPT_FINAL_WAIT: "1",
    CHECK_DROP_ONCE: "1",
    RECONNECT_FAST: "1",
    WATCH_FAIL_ONCE: "1",
    REPLY: `coord-link: ${link}\ncoord-run: ${runWord}`,
    WATCH_OUTCOME: outcome
  });
  expect(code, output).toBe(0);
  expect(output.match(/Cannot read run state from coord-aws/g)).toHaveLength(1);
  expect(output.match(/Reconnected to coord-aws/g)).toHaveLength(1);
  const watches = view.read("watch-args").trim().split("\n");
  expect(watches).toHaveLength(2);
  for (const row of watches) {
    const parts = row.split(":");
    expect(parts[1]).toBe("remote-watch");
    expect(parts[3]).toBe(runWord);
  }
  expect(view.read("ssh.log").match(/ProxyCommand=false/g)).toHaveLength(2);
  expect(output.trimEnd().endsWith(
    "Closed the connection to coord-aws.\nIssue 42: Complete\nPull request: https://github.com/example/app/pull/42"
  )).toBe(true);
  expect(view.closed()).toBe(true);
  const socketDir = view.read("socket-dir").trim();
  expect(socketDir).toBeTruthy();
  expect(existsSync(socketDir)).toBe(false);
});

it("returns an already-finished outcome immediately without forwarding a port or opening a browser", async () => {
  const view = fixture();
  const run = { start: "issue-42:abc/1", primary: null };
  const outcome = remoteLine("coord-outcome", {
    code: 3,
    text: "Issue 42: Needs attention\n[WARN] Post-completion hook 'grade' failed (exit 3).\nPull request: https://github.com/example/app/pull/42"
  });
  const { code, output } = await view.run({
    NATURAL_EXIT: "1",
    REPLY: `coord-link: ${link}\n${remoteLine("coord-run", run)}${outcome}`.trimEnd()
  });
  expect(code, output).toBe(3);
  expect(view.read("ssh.log")).not.toContain("-O forward");
  expect(view.read("open.log")).toBe("");
  expect(view.read("watch-args")).toBe("");
  expect(output.trimEnd().endsWith(
    "Closed the connection to coord-aws.\nIssue 42: Needs attention\n[WARN] Post-completion hook 'grade' failed (exit 3).\nPull request: https://github.com/example/app/pull/42"
  )).toBe(true);
  expect(view.closed()).toBe(true);
  const socketDir = view.read("socket-dir").trim();
  expect(socketDir).toBeTruthy();
  expect(existsSync(socketDir)).toBe(false);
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
