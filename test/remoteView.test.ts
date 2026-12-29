import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const validLink = `http://127.0.0.1:41234/launch/${"a".repeat(64)}`;

const makeRemoteFixture = (options: {
  coordScript?: string;
  installInLocalBin?: boolean;
  installInPathDir?: string;
  bashrc?: string;
  sshConnectExit?: number;
  forwardExit?: number;
  failFirstCheck?: boolean;
  tmuxPath?: string;
} = {}) => {
  const root = mkdtempSync(join(tmpdir(), "coord remote-view-"));
  roots.push(root);
  const [bin, home, install, temp] = ["bin", "home", "install", "temp"].map((name) => join(root, name)) as [
    string,
    string,
    string,
    string
  ];
  for (const dir of [bin, join(home, ".local/bin"), join(home, "work/app"), install, temp]) {
    mkdirSync(dir, { recursive: true });
  }
  const writeExecutable = (filePath: string, body: string) =>
    writeFileSync(filePath, `#!/usr/bin/env bash\n${body}`, { mode: 0o755 });

  if (options.bashrc !== undefined) {
    writeFileSync(join(home, ".bashrc"), options.bashrc, { mode: 0o600 });
    writeFileSync(join(home, ".bash_profile"), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n', { mode: 0o600 });
  }

  if (options.coordScript !== undefined) {
    const coordTarget = options.installInPathDir
      ? join(options.installInPathDir, "coord")
      : join(install, "coord");
    mkdirSync(options.installInPathDir ?? install, { recursive: true });
    writeExecutable(coordTarget, options.coordScript);
    if (options.installInLocalBin !== false && !options.installInPathDir) {
      symlinkSync(coordTarget, join(home, ".local/bin/coord"));
    }
  }

  writeExecutable(
    join(bin, "tmux"),
    `if [ "$1" = "show-environment" ]; then echo "PATH=${options.tmuxPath ?? "$PATH"}"; exit 0; fi\nexit 0\n`
  );

  const checkCounterFile = join(root, "check-count");
  writeExecutable(
    join(bin, "ssh"),
    `printf '%s\\n' "$*" >>"${root}/ssh.log"
case " $* " in
  *" -O forward "*) exit "${options.forwardExit ?? 0}" ;;
  *" -O check "*)
    count=0
    [ -f "${checkCounterFile}" ] && count=$(cat "${checkCounterFile}")
    count=$((count + 1))
    echo "$count" >"${checkCounterFile}"
    if [ "${options.failFirstCheck ? "1" : "0"}" = "1" ] && [ "$count" = "1" ]; then
      exit 255
    fi
    exit 0
    ;;
  *" -O "*) exit 0 ;;
  *" -M "*) exit "${options.sshConnectExit ?? 0}" ;;
esac
cd "$HOME" && SHELL=/bin/bash exec /bin/bash -c "\${!#}"
`
  );

  for (const name of ["open", "xdg-open"]) {
    writeExecutable(
      join(bin, name),
      `printf '%s\\n' "$*" >>"${root}/open.log"
cp "$1" "${root}/opened.html"
printf '%s\\n' "$(stat -f '%Lp' "$1" 2>/dev/null || stat -c '%a' "$1")" >"${root}/opened.mode"
`
    );
  }

  const read = (name: string) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "");

  const run = async (
    args: readonly string[] = ["coord-aws", "42", join(home, "work/app")],
    extra: {
      stopAfterOpen?: boolean;
      stopOnOutput?: (combined: string) => boolean;
      shellStartTimeoutMs?: number;
      reconnectIntervalMs?: number;
    } = {}
  ) => {
    const controller = new AbortController();
    let stdout = "";
    let stderr = "";
    const checkStop = () => {
      const combined = stdout + stderr;
      if (extra.stopOnOutput?.(combined)) {
        controller.abort();
      } else if (extra.stopAfterOpen !== false && !extra.stopOnOutput && stdout.includes("Tunnel open")) {
        controller.abort();
      }
    };
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      TMPDIR: temp,
      SHELL: "/bin/bash"
    };
    const code = await runCli(["remote", ...args], {
      io: {
        env,
        cwd: root,
        stdout: (msg) => {
          stdout += msg;
          checkStop();
        },
        stderr: (msg) => {
          stderr += msg;
          checkStop();
        }
      },
      remoteOptions: {
        signal: controller.signal,
        opener: "open",
        shellStartTimeoutMs: extra.shellStartTimeoutMs ?? 1_500,
        reconnectIntervalMs: extra.reconnectIntervalMs ?? 25
      }
    });
    return { code, stdout, stderr, output: stdout + stderr };
  };

  return { root, home, bin, temp, read, run };
};

const decodeRemoteHostBody = `
if [ "$1" != "remote-host" ]; then
  echo "coord: Unknown command $1." >&2
  exit 2
fi
node="${process.execPath}"
"$node" -e '
  const fs = require("node:fs");
  const countFile = process.env.HOME + "/starts";
  const prev = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) : 0;
  fs.writeFileSync(countFile, String(prev + 1));
  const decoded = JSON.parse(Buffer.from(process.argv[1], "base64url").toString("utf8"));
  fs.writeFileSync(process.env.HOME + "/decoded.json", JSON.stringify(decoded));
' "$2"
`;

describe("coord remote", () => {
  it("opens coord's one-time link through a loopback tunnel on the same port with a private launch file", async () => {
    const view = makeRemoteFixture({
      coordScript: `${decodeRemoteHostBody}
echo "Preparing remote issue 42..." >&2
echo "coord-link: ${validLink}"
`
    });
    const { code, stdout, stderr } = await view.run();
    expect(code).toBe(0);
    expect(stderr).toContain("Preparing remote issue 42...");
    expect(stdout).toContain("Tunnel open to coord-aws on port 41234.");
    expect(JSON.parse(view.read("home/decoded.json"))).toEqual({ key: "42", repository: "work/app" });
    expect(view.read("ssh.log")).toContain("-O forward -L 127.0.0.1:41234:127.0.0.1:41234 coord-aws");
    expect(view.read("opened.html")).toContain(`0;url=${validLink}"`);
    expect(view.read("opened.mode").trim()).toBe("600");
    // Process arguments and console output never contain the redeemable link.
    expect(view.read("open.log") + view.read("ssh.log") + stdout + stderr).not.toContain("/launch/");
    expect(view.read("ssh.log")).toContain("-O exit coord-aws");
    expect(readdirSync(view.temp)).toEqual([]);
  });

  it("opens nothing when the link is invalid, missing, or the local port is busy", async () => {
    const foreign = makeRemoteFixture({
      coordScript: `${decodeRemoteHostBody}\necho "coord-link: http://example.com:41234/launch/${"a".repeat(64)}"\n`
    });
    const busy = makeRemoteFixture({
      forwardExit: 255,
      coordScript: `
${decodeRemoteHostBody}
echo "redeemed-check-never-called" >"$HOME/not-redeemed"
echo "coord-link: ${validLink}"
`
    });
    const noLink = makeRemoteFixture({
      coordScript: `${decodeRemoteHostBody}\nexit 0\n`
    });

    const results = await Promise.all([foreign.run(), busy.run(), noLink.run()]);
    expect(results.map((r) => r.code)).toEqual([1, 1, 1]);
    expect(results[0]!.stderr).toContain("unexpected link");
    expect(results[1]!.stderr).toContain("cannot use port 41234");
    expect(results[2]!.stderr).toContain("no page link");
    for (const view of [foreign, busy, noLink]) {
      expect(view.read("open.log")).toBe("");
      expect(view.read("opened.html")).toBe("");
      expect(readdirSync(view.temp)).toEqual([]);
    }
    void statSync;
  });

  it("finds coord via interactive startup PATH, ignores noisy shell output, falls back to sh on early exit, and preserves spaces and quotes", async () => {
    // 1. Tool reachable only after Ubuntu's interactive guard in ~/.bashrc, plus noisy stdout/stderr.
    const customDir = mkdtempSync(join(tmpdir(), "coord-custom-bin-"));
    roots.push(customDir);
    const interactiveOnly = makeRemoteFixture({
      installInLocalBin: false,
      installInPathDir: customDir,
      bashrc: `
case $- in
  *i*) ;;
  *) return ;;
esac
echo "WELCOME TO NOISY UBUNTU STDOUT"
echo "noisy login stderr banner" >&2
export PATH="${customDir}:$PATH"
`,
      coordScript: `${decodeRemoteHostBody}\necho "extra stdout noise"\necho "coord-link: ${validLink}"\n`
    });
    const trickyRepo = `work/my 'quoted' "app" $dir`;
    const first = await interactiveOnly.run(["coord-aws", "42", join(interactiveOnly.home, trickyRepo)]);
    expect(first.code).toBe(0);
    expect(first.stdout).not.toContain("WELCOME TO NOISY UBUNTU STDOUT");
    expect(first.stdout).not.toContain("extra stdout noise");
    expect(interactiveOnly.read("home/starts").trim()).toBe("1");
    expect(JSON.parse(interactiveOnly.read("home/decoded.json"))).toEqual({
      key: "42",
      repository: trickyRepo
    });

    // 2. Login shell exits early before running the command -> falls back to plain /bin/sh + tmux PATH once.
    const tmuxDir = mkdtempSync(join(tmpdir(), "coord-tmux-bin-"));
    roots.push(tmuxDir);
    const earlyExit = makeRemoteFixture({
      installInLocalBin: false,
      installInPathDir: tmuxDir,
      tmuxPath: `${tmuxDir}:/usr/bin:/bin`,
      bashrc: "exit 0\n",
      coordScript: `${decodeRemoteHostBody}\necho "coord-link: ${validLink}"\n`
    });
    const second = await earlyExit.run();
    expect(second.code).toBe(0);
    expect(earlyExit.read("home/starts").trim()).toBe("1");
  });

  it("reconnects a dropped SSH tunnel without starting the issue a second time and reports each setup failure clearly", async () => {
    const reconnecting = makeRemoteFixture({
      failFirstCheck: true,
      coordScript: `${decodeRemoteHostBody}\necho "coord-link: ${validLink}"\n`
    });
    const res = await reconnecting.run(["coord-aws", "42", join(reconnecting.home, "work/app")], {
      stopOnOutput: (out) => out.includes("Reconnected to coord-aws.")
    });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Lost the connection to coord-aws.");
    expect(res.stdout).toContain("Reconnected to coord-aws.");
    expect(reconnecting.read("home/starts").trim()).toBe("1");
    expect(reconnecting.read("ssh.log")).toContain("-o BatchMode=yes -L 127.0.0.1:41234:127.0.0.1:41234 coord-aws");

    const errorCases: Array<{
      label: string;
      fixture: ReturnType<typeof makeRemoteFixture>;
      expected: RegExp;
    }> = [
      {
        label: "SSH fails",
        fixture: makeRemoteFixture({ sshConnectExit: 255 }),
        expected: /cannot connect to coord-aws.*ssh coord-aws/i
      },
      {
        label: "coord missing",
        fixture: makeRemoteFixture({ installInLocalBin: false }),
        expected: /coord is not installed on coord-aws.*pnpm build/i
      },
      {
        label: "coord too old",
        fixture: makeRemoteFixture({
          coordScript: 'echo "coord: Unknown command remote-host." >&2\nexit 2\n'
        }),
        expected: /update coord on coord-aws/i
      },
      {
        label: "repository not onboarded",
        fixture: makeRemoteFixture({
          coordScript:
            "printf '%s\\n' 'coord: /home/ubuntu/work/app is not onboarded in this worktree. Run `coord onboard /home/ubuntu/work/app`.' >&2\nexit 2\n"
        }),
        expected: /coord onboard \/home\/ubuntu\/work\/app/
      },
      {
        label: "port in use",
        fixture: makeRemoteFixture({
          forwardExit: 255,
          coordScript: `${decodeRemoteHostBody}\necho "coord-link: ${validLink}"\n`
        }),
        expected: /port 41234.*close the other `coord remote` or program/i
      }
    ];

    for (const item of errorCases) {
      const outcome = await item.fixture.run();
      expect(outcome.code, item.label).toBe(1);
      expect(outcome.stderr, item.label).toMatch(item.expected);
      expect(item.fixture.read("open.log"), item.label).toBe("");
    }

    // Neither shell reaches coord (both shells exit before printing the start marker).
    const brokenShells = makeRemoteFixture({});
    writeFileSync(
      join(brokenShells.bin, "ssh"),
      `#!/usr/bin/env bash
case " $* " in
  *" -O "* | *" -M "*) exit 0 ;;
esac
echo "profile syntax error near token" >&2
exit 2
`,
      { mode: 0o755 }
    );
    const neither = await brokenShells.run();
    expect(neither.code).toBe(1);
    expect(neither.stderr).toContain("coord-aws");
    expect(neither.stderr).toContain("startup files");
    expect(neither.stderr).toContain("profile syntax error near token");
  });
});
