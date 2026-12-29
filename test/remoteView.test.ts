import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, beforeAll, expect, it } from "vitest";
import { decodeRemoteTarget } from "../src/remote.js";
import { ensureBuilt } from "./support/workspaceFixture.js";

const roots: string[] = [];
let entry = "";
beforeAll(() => { entry = ensureBuilt(); });
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const link = `http://127.0.0.1:41234/launch/${"a".repeat(64)}`;
const answer = `echo "Started issue 42." >&2; echo "coord-link: ${link}"\n`;

/** The real command, joined to a stand-in coord by an ssh that runs the remote command here. */
const fixture = (coordBody: string | null, startup: Record<string, string> = {}) => {
  // The space checks that paths are quoted.
  const root = mkdtempSync(join(tmpdir(), "coord remote-view-"));
  roots.push(root);
  const [bin, home, temp] = ["bin", "home", "temp"].map(name => join(root, name)) as [string, string, string];
  for (const dir of [bin, join(home, ".local/bin"), join(home, "tools"), temp]) mkdirSync(dir, { recursive: true });
  const script = (path: string, body: string) => writeFileSync(path, "#!/bin/bash\n" + body, { mode: 0o755 });
  if (coordBody !== null) {
    script(join(root, "coord"), `printf '%s\\n' "$*" >>"$HOME/args"\n${coordBody}`);
    symlinkSync(join(root, "coord"), join(home, ".local/bin/coord"));
  }
  for (const [name, body] of Object.entries(startup)) writeFileSync(join(home, name), body);
  script(join(home, "tools/server-tool"), "exit 0\n");
  script(join(bin, "tmux"), `echo "PATH=$HOME/tools"\n`);
  // Each control request succeeds unless the case says otherwise. Anything else is the remote command.
  script(join(bin, "ssh"), `printf '%s\\n' "$*" >>"${root}/ssh.log"
case " $* " in
  *" -O forward "*) exit "\${FORWARD_STATUS:-0}" ;;
  *" -O check "*) [ ! -e "${root}/dropped" ] || { rm "${root}/dropped"; exit 255; }; exit 0 ;;
  *" -O "*) exit 0 ;;
  *" -M "*) exit "\${CONNECT_STATUS:-0}" ;;
esac
[ -z "$ACCOUNT_CLOSED" ] || { echo "This account is closed." >&2; exit 1; }
cd "$HOME" && exec /bin/bash -c "\${!#}"
`);
  for (const name of ["open", "xdg-open"]) script(join(bin, name), `printf '%s\\n' "$*" >>"${root}/open.log"; cp "$1" "${root}/opened.html"\n`);
  const read = (name: string) => existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "";
  const run = async (env: NodeJS.ProcessEnv = {}, { until = "Tunnel open", repository = join(home, "work/app") } = {}) => {
    // Like a real SSH session, the remote shell gets no controlling terminal.
    const child = spawn(process.execPath, [entry, "remote", "coord-aws", "42", repository], { detached: true,
      env: { HOME: home, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, SHELL: "/bin/bash", TMPDIR: temp, ...env } });
    let output = "";
    const collect = (data: Buffer) => {
      output += String(data);
      if (output.includes(until)) child.kill("SIGTERM");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const code = await Promise.race([
      new Promise<number | null>(resolve => child.once("close", resolve)),
      wait(15000, undefined, { ref: false }).then(() => { child.kill("SIGKILL"); throw new Error("Timed out: " + output); })
    ]);
    // The link opens the agents' terminals, so nothing may show it.
    expect(output + read("open.log") + read("ssh.log")).not.toContain("/launch/");
    expect(readdirSync(temp)).toEqual([]);
    return { code, output };
  };
  const starts = () => read("home/args").split("\n").filter(Boolean);
  return { root, home, read, run, starts };
};

it("opens coord's one-time link through a loopback tunnel on the same port", async () => {
  const view = fixture(answer);
  const repository = join(view.home, `work/it's "my" $HOME app`);
  const { code, output } = await view.run({}, { repository });
  expect(code).toBe(143);
  expect(output).toContain("Started issue 42.");
  expect(output).toContain("Tunnel open to coord-aws on port 41234.");
  // The path is relative to the home directory on the other machine.
  expect(view.starts()).toEqual([expect.stringMatching(/^remote-host [\w-]+$/)]);
  expect(decodeRemoteTarget(view.starts()[0]!.split(" ")[1]!)).toEqual({ key: "42", repository: `work/it's "my" $HOME app` });
  expect(view.read("ssh.log")).toContain("-O forward -L 127.0.0.1:41234:127.0.0.1:41234 coord-aws");
  expect(view.read("opened.html")).toContain(`0;url=${link}"`);
  expect(view.read("ssh.log")).toContain("-O exit coord-aws");
});

it("finds the server's tools whatever its shell startup does, and starts the issue once", async () => {
  const needsTool = `server-tool || { echo "no server-tool" >&2; exit 1; }\n${answer}`;
  const views = [
    // Ubuntu's Bash startup file skips its later lines in a shell that is not interactive.
    fixture(needsTool, { ".bash_profile": '. "$HOME/.bashrc"\n',
      ".bashrc": 'case $- in *i*) ;; *) return ;; esac\nPATH="$HOME/tools:$PATH"\necho "Welcome"; echo "Notice" >&2\n' }),
    // This one ends before coord runs, so the running tmux server supplies the PATH.
    fixture(needsTool, { ".bash_profile": "exit 0\n" })
  ];
  for (const { code, output } of await Promise.all(views.map(view => view.run()))) {
    expect(output).toContain("Tunnel open");
    expect(output).not.toMatch(/Welcome|Notice/);
    expect(code).toBe(143);
  }
  for (const view of views) expect(view.starts()).toHaveLength(1);
});

it("reconnects a dropped connection without starting the issue again", async () => {
  const view = fixture(answer);
  writeFileSync(join(view.root, "dropped"), "");
  const { code, output } = await view.run({}, { until: "Reconnected to coord-aws" });
  expect(output).toContain("Lost the connection to coord-aws.");
  expect(code).toBe(143);
  expect(view.starts()).toHaveLength(1);
  expect(view.read("ssh.log")).toMatch(/-M .*BatchMode=yes -L 127\.0\.0\.1:41234:127\.0\.0\.1:41234 coord-aws/);
});

it("opens nothing and names the machine and the fix when something is missing", async () => {
  const install = "bootstrap.sh | sh";
  const cases: [ReturnType<typeof fixture>, NodeJS.ProcessEnv, string[]][] = [
    [fixture(answer), { CONNECT_STATUS: "255" }, ["cannot connect to coord-aws", "ssh coord-aws works"]],
    [fixture(answer), { ACCOUNT_CLOSED: "1" }, ["on coord-aws", "This account is closed.", "startup files"]],
    [fixture(null), {}, ["coord is not installed on coord-aws", install]],
    [fixture('echo "coord: Unknown command $1." >&2; exit 2\n'), {}, ["coord on coord-aws is too old", install]],
    [fixture('echo "coord: /srv/app is not onboarded. Run \\`coord onboard /srv/app\\`." >&2; exit 2\n'), {}, ["coord onboard /srv/app", "coord-aws opened no page"]],
    [fixture(answer), { FORWARD_STATUS: "255" }, ["cannot use port 41234 on this computer", "coord remote"]],
    [fixture(`echo "coord-link: http://example.com:41234/launch/${"a".repeat(64)}"\n`), {}, ["coord-aws sent an unexpected link"]],
    [fixture(answer + answer), {}, ["coord-aws sent an unexpected link"]]
  ];
  const results = await Promise.all(cases.map(([view, env]) => view.run(env)));
  results.forEach(({ code, output }, index) => {
    for (const text of cases[index]![2]) expect(output).toContain(text);
    expect(code).toBe(1);
    expect(cases[index]![0].read("open.log")).toBe("");
  });
});
