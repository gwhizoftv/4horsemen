import { afterEach, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  gitAuthorSettings,
  gitCredentialResponse,
  gitCredentialHelperCommand,
  verifyGitHubAccess,
  withGitHubAccount
} from "../src/githubAuth.js";
import type { ProcessOptions, ProcessResult } from "../src/runLoop.js";

type Call = { argv: readonly string[]; env: NodeJS.ProcessEnv | undefined };

/** Fake gh: `auth token --user acct` answers `token`, `api` answers from `api`. */
const fakeRunner = (input: {
  token?: string | null;
  api?: (argv: readonly string[]) => ProcessResult;
}) => {
  const calls: Call[] = [];
  const runner = async (argv: readonly string[], _cwd: string, options?: ProcessOptions): Promise<ProcessResult> => {
    calls.push({ argv, env: options?.env });
    if (argv[0] === "gh" && argv[1] === "auth" && argv[2] === "token") {
      return input.token === null || input.token === undefined
        ? { exitCode: 1, stdout: "", stderr: "no oauth token found for github.com account acct" }
        : { exitCode: 0, stdout: `${input.token}\n`, stderr: "" };
    }
    if (argv[0] === "gh" && argv[1] === "api" && input.api !== undefined) return input.api(argv);
    return { exitCode: 0, stdout: "ok", stderr: "" };
  };
  return { runner, calls };
};

const ambient = { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
afterEach(() => {
  for (const [key, value] of Object.entries(ambient)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("GitHub account binding", () => {
  it("runs a custom install's saved credential helper without its install-time override, retaining the product PATH", () => {
    const root = mkdtempSync(resolve(tmpdir(), "coord-credential-node-"));
    try {
      const bin = resolve(root, "bin");
      mkdirSync(bin);
      writeFileSync(resolve(bin, "node"), "#!/bin/sh\n[ \"$1\" = --version ] || exit 99\necho v16.18.0\n", { mode: 0o700 });
      mkdirSync(resolve(root, "dist"));
      mkdirSync(resolve(root, "scripts/lib"), { recursive: true });
      const runtime = resolve(root, "scripts/lib/node-runtime.sh");
      writeFileSync(runtime, readFileSync(resolve("scripts/lib/node-runtime.sh")), { mode: 0o700 });
      const entry = resolve(root, "dist/receiver.cjs");
      writeFileSync(entry, `const fs = require('node:fs'); const cp = require('node:child_process');
process.stdout.write(JSON.stringify({args: process.argv.slice(2), input: fs.readFileSync(0, 'utf8'), product: cp.execFileSync('node', ['--version'], {encoding: 'utf8'}).trim()}));`);
      const command = gitCredentialHelperCommand("acct", entry).slice(1);
      expect(command.startsWith(`'${runtime}' --fallback-node `)).toBe(true);
      const result = spawnSync("/bin/sh", ["-c", `${command} get`], {
        input: "protocol=https\nhost=github.com\n", encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, NVM_DIR: resolve(root, "no-nvm"), COORD_NODE: undefined }
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ args: ["auth", "git-credential", "--account", "acct", "get"],
        input: "protocol=https\nhost=github.com\n", product: "v16.18.0" });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("gives gh the named account's token and git the account helper, and leaves everything else alone", async () => {
    process.env.GH_TOKEN = "ambient-other-account";
    process.env.GITHUB_TOKEN = "ambient-other-account";
    const { runner, calls } = fakeRunner({ token: "tok-acct" });
    const bound = withGitHubAccount(runner, "acct", "/coord/dist/main.js");

    await bound(["gh", "issue", "view", "1"], "/work");
    const lookup = calls.find((call) => call.argv[2] === "token")!;
    expect(lookup.argv).toEqual(["gh", "auth", "token", "--hostname", "github.com", "--user", "acct"]);
    expect(lookup.env?.GH_TOKEN).toBeUndefined();
    expect(lookup.env?.GITHUB_TOKEN).toBeUndefined();
    const gh = calls.at(-1)!;
    expect(gh.argv).toEqual(["gh", "issue", "view", "1"]);
    expect(gh.env?.GH_TOKEN).toBe("tok-acct");
    expect(gh.env?.GITHUB_TOKEN).toBeUndefined();

    await bound(["git", "ls-remote", "origin"], "/work");
    expect(calls.at(-1)!.argv).toEqual([
      "git",
      "-c", "credential.https://github.com.helper=",
      "-c", `credential.https://github.com.helper=!'/coord/scripts/lib/node-runtime.sh' --fallback-node '${process.execPath}' '/coord/dist/main.js' auth git-credential --account acct`,
      "ls-remote", "origin"
    ]);

    const productEnv = { PATH: "/bin" };
    await bound(["pnpm", "check"], "/work", { env: productEnv });
    expect(calls.at(-1)).toEqual({ argv: ["pnpm", "check"], env: productEnv });

    expect(withGitHubAccount(runner, null)).toBe(runner);
  });

  it("refuses rather than running gh as another account when the saved token is unavailable", async () => {
    const { runner, calls } = fakeRunner({ token: null });
    await expect(withGitHubAccount(runner, "acct")(["gh", "pr", "list"], "/work")).rejects.toThrow(
      "GitHub authentication for acct is unavailable.\nRun: coord auth login"
    );
    expect(calls.some((call) => call.argv[1] === "pr")).toBe(false);
  });

  it("verifies the login and repository access with actionable failures", async () => {
    const verify = (api: (argv: readonly string[]) => ProcessResult) =>
      verifyGitHubAccess({ account: "acct", origin: "https://acct@github.com/acme/app.git", cwd: "/work",
        runner: fakeRunner({ token: "tok", api }).runner });
    const ok = { exitCode: 0, stderr: "" };

    const profile = { login: "Acct", id: 4242 };
    const access = await verify((argv) => argv[2] === "user"
      ? { ...ok, stdout: JSON.stringify(profile) } : { ...ok, stdout: "acme/app\n" });
    expect(access).toEqual({ account: "acct", login: "Acct", profile, repository: "acme/app" });
    expect(gitAuthorSettings(access.profile)).toEqual([["user.name", "Acct"], ["user.email", "4242+Acct@users.noreply.github.com"]]);
    for (const id of [undefined, 0, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(verify(() => ({ ...ok, stdout: JSON.stringify({ login: "acct", id }) }))).rejects.toThrow("numeric user ID");
    }
    await expect(verify(() => ({ exitCode: 1, stdout: "", stderr: "HTTP 401: Bad credentials (https://api.github.com/user)" })))
      .rejects.toThrow("GitHub authentication for acct has expired or been revoked.\nRun: coord auth login");
    await expect(verify(() => ({ ...ok, stdout: JSON.stringify({ login: "someone-else", id: null }) })))
      .rejects.toThrow("The saved GitHub credential for acct authenticates as someone-else.\nRun: coord auth login");
    await expect(verify(() => ({ ...ok, stdout: JSON.stringify({ login: "", id: null }) })))
      .rejects.toThrow("The saved GitHub credential for acct authenticates as an unknown user.\nRun: coord auth login");
    await expect(verify((argv) => argv[2] === "user" ? { ...ok, stdout: JSON.stringify(profile) } : { exitCode: 1, stdout: "", stderr: "HTTP 404: Not Found" }))
      .rejects.toThrow("GitHub account acct cannot access acme/app: HTTP 404: Not Found.");
    await expect(verifyGitHubAccess({ account: "acct", origin: "git@github.com:acme/app.git", cwd: "/work",
      runner: fakeRunner({ token: "tok" }).runner })).rejects.toThrow("needs an https://github.com/");
  });

  it("answers Git's credential protocol only for github.com https, and stops Git on failure", async () => {
    const request = "protocol=https\nhost=github.com\nusername=other\n";
    const answer = (operation: string, token: string | null, body = request) =>
      gitCredentialResponse({ operation, request: body, account: "acct", cwd: "/work", runner: fakeRunner({ token }).runner });

    expect(await answer("get", "tok")).toEqual({ stdout: "username=acct\npassword=tok\n", stderr: "" });
    expect(await answer("get", null)).toEqual({
      stdout: "quit=1\n",
      stderr: "GitHub authentication for acct is unavailable.\nRun: coord auth login\n"
    });
    expect(await answer("store", "tok")).toEqual({ stdout: "", stderr: "" });
    expect(await answer("erase", "tok")).toEqual({ stdout: "", stderr: "" });
    expect(await answer("get", "tok", "protocol=https\nhost=example.com\n")).toEqual({ stdout: "", stderr: "" });
  });

  it("lends a Grok session's own token to Git only after GitHub names the selected account", async () => {
    const request = "protocol=https\nhost=github.com\n";
    const answer = async (grokToken: string, login: string | null, stored: string | null = null) => {
      const fake = fakeRunner({ token: stored, api: () => login === null ? { exitCode: 1, stdout: "", stderr: `HTTP 401 for ${grokToken}` }
        : { exitCode: 0, stdout: JSON.stringify({ login, id: 7 }), stderr: "" } });
      const result = await gitCredentialResponse({ operation: "get", request, account: "acct", cwd: "/work", runner: fake.runner, grokToken });
      return { ...result, checks: fake.calls.filter((call) => call.argv[1] === "api") };
    };
    const verified = await answer("session-secret", "Acct");
    expect(verified.stdout).toBe("username=acct\npassword=session-secret\n");
    expect(verified.checks).toHaveLength(1);
    expect(verified.checks[0]!.env?.GH_TOKEN).toBe("session-secret");
    // The saved login stays the source whenever it can be read.
    expect(await answer("session-secret", "acct", "stored")).toMatchObject({ stdout: "username=acct\npassword=stored\n", checks: [] });
    for (const [token, login] of [["session-secret", "someone-else"], ["session-secret", null], ["", "acct"], ["two words", "acct"]] as const) {
      const refused = await answer(token, login);
      expect(refused.stdout).toBe("quit=1\n");
      expect(refused.stderr).toContain("could not be verified as acct");
      if (token !== "") expect(refused.stderr).not.toContain(token);
    }
  });
});
