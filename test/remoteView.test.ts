import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";
import { repoRoot } from "./support/workspaceFixture.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const link = `http://127.0.0.1:41234/launch/${"a".repeat(64)}`;

/** Both real scripts, joined by an ssh that runs the remote command here. A
 * stand-in coord opens its launch page through xdg-open, as the browser viewer does. */
const fixture = (coordBody: string) => {
  // The space checks that the file:// address is decoded.
  const root = mkdtempSync(join(tmpdir(), "coord remote-view-"));
  roots.push(root);
  const [bin, home, install, temp] = ["bin", "home", "install", "temp"].map(name => join(root, name)) as [string, string, string, string];
  for (const dir of [bin, join(home, ".local/bin"), join(home, "work/app"), join(install, "scripts"), temp]) mkdirSync(dir, { recursive: true });
  for (const name of ["remote-view.sh", "remote-view-host.sh"]) copyFileSync(join(repoRoot, "scripts", name), join(install, "scripts", name));
  const script = (path: string, body: string) => writeFileSync(path, "#!/bin/bash\n" + body, { mode: 0o755 });
  script(join(install, "coord"), coordBody);
  symlinkSync(join(install, "coord"), join(home, ".local/bin/coord"));
  script(join(bin, "tmux"), 'echo "PATH=$PATH"\n');
  // A master and each control request succeed. Anything else is the remote command.
  script(join(bin, "ssh"), `printf '%s\\n' "$*" >>"${root}/ssh.log"
case " $* " in
  *" -O forward "*) exit "\${FORWARD_STATUS:-0}" ;;
  *" -O "* | *" -M "*) exit 0 ;;
esac
cd "$HOME" && exec /bin/bash -c "\${!#}"
`);
  for (const name of ["open", "xdg-open"]) script(join(bin, name), `printf '%s\\n' "$*" >>"${root}/open.log"; cp "$1" "${root}/opened.html"\n`);
  const launch = join(root, "launch page.html");
  const publish = (url: string) => writeFileSync(launch, `<meta http-equiv="refresh" content="0;url=${url}"><title>Opening Coord</title>`);
  publish(link);
  const read = (name: string) => existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "";
  const run = async (env: NodeJS.ProcessEnv = {}) => {
    const child = spawn(join(install, "scripts/remote-view.sh"), ["coord-aws", "42", join(home, "work/app")],
      { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMPDIR: temp, LAUNCH: `file://${encodeURI(launch)}`, ...env } });
    let output = "";
    child.stdout.on("data", data => {
      output += data;
      if (output.includes("Tunnel open")) child.kill("SIGTERM");
    });
    child.stderr.on("data", data => { output += data; });
    const code = await Promise.race([
      new Promise<number | null>(resolve => child.once("close", resolve)),
      wait(10000, undefined, { ref: false }).then(() => { child.kill("SIGKILL"); throw new Error("Timed out: " + output); })
    ]);
    return { code, output };
  };
  return { root, temp, publish, read, run };
};

it("opens coord's one-time link through a loopback tunnel on the same port", async () => {
  const view = fixture('printf "%s\\n" "$@" >"$HOME/args"; xdg-open "$LAUNCH"; echo "Connected 1 browser terminal(s)."\n');
  const { code, output } = await view.run();
  expect(code).toBe(143);
  expect(output).toContain("Connected 1 browser terminal(s).");
  expect(view.read("home/args").split("\n").slice(0, 3)).toEqual(["attach", "42", "--product"]);
  expect(view.read("home/args")).toMatch(/home\/work\/app\n--owner-ui\nxterm\n$/);
  expect(view.read("ssh.log")).toContain("-O forward -L 127.0.0.1:41234:127.0.0.1:41234 coord-aws");
  expect(view.read("opened.html")).toContain(`0;url=${link}"`);
  // Process arguments are visible to other users, so the link stays out of them.
  expect(view.read("open.log") + view.read("ssh.log")).not.toContain("/launch/");
  expect(view.read("ssh.log")).toContain("-O exit coord-aws");
  expect(readdirSync(view.temp)).toEqual([]);
});

it("opens nothing when the link, the port or the page is unavailable", async () => {
  const opens = 'xdg-open "$LAUNCH"\n';
  const foreign = fixture(opens);
  foreign.publish("http://example.com:41234/launch/" + "a".repeat(64));
  const busy = fixture(opens);
  const already = fixture("exit 0\n");
  const refused = fixture('echo "No runtime state exists for issue 42." >&2; exit 1\n');
  const results = await Promise.all([foreign.run(), busy.run({ FORWARD_STATUS: "255" }), already.run(), refused.run()]);
  expect(results.map(result => result.code)).toEqual([1, 1, 1, 1]);
  expect(results[0].output).toContain("unexpected link");
  expect(results[1].output).toContain("cannot use port 41234");
  expect(results[2].output).toContain("already open in a browser");
  expect(results[3].output).toContain("No runtime state exists");
  for (const view of [foreign, busy, already, refused]) {
    expect(view.read("open.log")).toBe("");
    expect(readdirSync(view.temp)).toEqual([]);
  }
});
