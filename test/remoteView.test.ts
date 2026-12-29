import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { ensureBuilt } from "./support/workspaceFixture.js";
import { remoteRequest } from "../src/remote.js";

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
export PATH="$HOME/.local/bin:$PATH"
export STARTUP=1
exec /bin/bash -c "$2"`);
  script("ssh", `echo "$*" >>"$HOME/ssh.log"
case " $* " in
  *" -O forward "*) exit "\${BUSY:-0}" ;;
  *" -O check "*) exit 1 ;;
  *" -O "*) exit 0 ;;
  *" -M "*) exit "\${FAIL:-0}" ;;
esac
cd "$HOME" && exec /bin/bash -c "\${!#}"`);
  script("tmux", "exit 1");
  script("../.local/bin/coord", `echo "$STARTUP:$1:$2" >>"$HOME/args"
echo "$DIAGNOSTIC" >&2
echo "$REPLY"
exit "\${STATUS:-0}"`);
  for (const name of ["open", "xdg-open"]) script(name, `echo "$*" >>"$HOME/open.log"
"${process.execPath}" -e 'const fs = require("fs"), url = new URL(process.argv[1]); if ((fs.statSync(url).mode & 511) !== 384) process.exit(1); fs.copyFileSync(url, "opened.html")' "$1"`);
  const read = (name: string) => existsSync(join(home, name)) ? readFileSync(join(home, name), "utf8") : "";
  const run = async (env: NodeJS.ProcessEnv = {}) => {
    const child = spawn(process.execPath, [ensureBuilt(), "remote", "coord-aws", "42", join(home, product)],
      { cwd: home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SHELL: join(bin, "shell"), REPLY: "coord-link: " + link, ...env } });
    let output = "";
    child.stdout.on("data", data => {
      output += data;
      if (output.includes(env.RECONNECT ? "Reconnected" : "Tunnel open")) child.kill("SIGTERM");
    });
    child.stderr.on("data", data => { output += data; });
    const code = await Promise.race([
      new Promise<number | null>(resolve => child.once("close", resolve)),
      wait(12000, undefined, { ref: false }).then(() => { child.kill("SIGKILL"); throw new Error("Timed out"); })
    ]);
    expect(output + read("open.log") + read("ssh.log")).not.toContain("/launch/");
    return { code, output };
  };
  return { read, run };
};

it.each([false, true])("keeps a private loopback tunnel across noisy login or fallback (fallback %s)", async fallback => {
  const view = fixture();
  const { code, output } = await view.run(fallback ? { EARLY: "1" } : { RECONNECT: "1" });
  expect(code, output).toBe(143);
  const args = view.read("args").trim().split(":");
  expect(args.slice(0, 2)).toEqual([fallback ? "" : "1", "remote-host"]);
  expect(remoteRequest(args.slice(2))).toEqual({ key: "42", product });
  expect(view.read("ssh.log")).toContain("-O forward -L 127.0.0.1:41234:127.0.0.1:41234 coord-aws");
  expect(view.read("opened.html")).toContain(`0;url=${link}"`);
  expect(view.read("ssh.log")).toContain("-O exit coord-aws");
  if (!fallback) expect(view.read("ssh.log")).toContain("BatchMode=yes -L 127.0.0.1:41234:127.0.0.1:41234");
});

it.each([
  [{ REPLY: "coord-link: " + link.replace("127.0.0.1", "example.com") }, "Unexpected one-time link"],
  [{ REPLY: "coord-link: " + link + "\ncoord-link: " + link }, "Unexpected one-time link"],
  [{ BUSY: "1" }, "port 41234 on this computer"],
  [{ FAIL: "255" }, "ssh coord-aws"],
  [{ STATUS: "127", REPLY: "" }, "Install coord on coord-aws"],
  [{ STATUS: "2", REPLY: "" }, "update coord on coord-aws"],
  [{ STATUS: "1", DIAGNOSTIC: "Run coord onboard /path" }, "coord onboard /path"]
] as const)("opens nothing on failure %s", async (env, message) => {
  const view = fixture();
  const { code, output } = await view.run(env);
  expect(code).toBe(1);
  expect(output).toContain(message);
  expect(view.read("open.log")).toBe("");
});
