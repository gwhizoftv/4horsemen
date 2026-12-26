import { request } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startOwnerUiDaemon, type PtyHandle } from "../src/xtermDaemon.js";
import { ownerUiLaunchUrl, ownerUiPidfilePath, readOwnerUiPidfile } from "../src/xtermOwnerUi.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const fakePty = (pid = 4242): PtyHandle & { writes: string[]; killed: boolean } => {
  const writes: string[] = [];
  return {
    pid,
    writes,
    killed: false,
    write: (data) => { writes.push(data); },
    resize: () => undefined,
    kill() { this.killed = true; },
    onData: () => undefined,
    onExit: () => undefined
  };
};

const http = (port: number, path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path,
      method: init.method ?? "GET",
      headers: { host: `127.0.0.1:${port}`, ...init.headers }
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(chunk as Buffer));
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8")
      }));
    });
    req.on("error", reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });

describe("xterm owner UI daemon", () => {
  it("publishes a 0600 pidfile, rejects bad host/token, and exchanges a one-use launch code", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-xterm-"));
    roots.push(root);
    const daemon = await startOwnerUiDaemon({
      runtimeRoot: root,
      ptyFactory: () => fakePty(),
      tmux: async (args) => {
        if (args.includes("list-clients")) {
          return { exitCode: 0, stdout: "4242:/dev/ttys9:coord-1-_xterm-codex:$1:coord-1:codex\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "codex\n", stderr: "" };
      }
    });
    try {
      const pidfile = readOwnerUiPidfile(root);
      expect(pidfile?.port).toBe(daemon.port);
      expect(statSync(ownerUiPidfilePath(root)).mode & 0o777).toBe(0o600);

      const badHost = await http(daemon.port, "/control", {
        method: "POST",
        headers: { authorization: `Bearer ${daemon.pidfile.token}`, host: "example.com" },
        body: JSON.stringify({ op: "health" })
      });
      expect(badHost.status).toBe(400);

      const badToken = await http(daemon.port, "/control", {
        method: "POST",
        headers: { authorization: "Bearer nope" },
        body: JSON.stringify({ op: "health" })
      });
      expect(badToken.status).toBe(401);

      const registered = await http(daemon.port, "/control", {
        method: "POST",
        headers: { authorization: `Bearer ${daemon.pidfile.token}` },
        body: JSON.stringify({
          op: "register",
          id: "coord-1",
          group: "group",
          session: "coord-1",
          key: 1,
          socketPath: "/tmp/tmux.sock",
          agents: [{ id: "codex", theme: "Basic", fontFamily: "monospace", fontSize: 16 }]
        })
      });
      const body = JSON.parse(registered.body) as { code: string; port: number };
      const launch = await http(daemon.port, `/launch/${body.code}`);
      expect(launch.status).toBe(302);
      const replay = await http(daemon.port, `/launch/${body.code}`);
      expect(replay.status).toBe(403);
      expect(JSON.stringify(body)).not.toContain(daemon.pidfile.token);
      expect(readFileSync(ownerUiPidfilePath(root), "utf8")).toContain(daemon.pidfile.token);
      expect(ownerUiLaunchUrl(body.port, body.code)).toBe(`http://127.0.0.1:${body.port}/launch/${body.code}`);

      const location = String(launch.headers.location ?? "");
      const page = await http(daemon.port, location);
      expect(page.status).toBe(200);
      expect(page.body).toContain("coord owner UI");
      const stolen = await http(daemon.port, "/p/not-the-token/");
      expect(stolen.status).toBe(401);
    } finally {
      await daemon.close();
    }
  });

  it("expires a launch code and keeps the control token out of the launch URL", async () => {
    const root = mkdtempSync(join(tmpdir(), "coord-xterm-"));
    roots.push(root);
    let now = 1_000;
    const daemon = await startOwnerUiDaemon({
      runtimeRoot: root,
      now: () => now,
      ptyFactory: () => fakePty(),
      tmux: async () => ({ exitCode: 0, stdout: "", stderr: "" })
    });
    try {
      const registered = await http(daemon.port, "/control", {
        method: "POST",
        headers: { authorization: `Bearer ${daemon.pidfile.token}` },
        body: JSON.stringify({
          op: "register", id: "coord-1", group: "group", session: "coord-1", key: 1,
          socketPath: "/tmp/tmux.sock",
          agents: [{ id: "codex", theme: "Basic", fontFamily: "monospace", fontSize: 16 }]
        })
      });
      const body = JSON.parse(registered.body) as { code: string };
      now += 60_001;
      expect((await http(daemon.port, `/launch/${body.code}`)).status).toBe(403);
      expect(body.code).not.toContain(daemon.pidfile.token);
    } finally {
      await daemon.close();
    }
  });
});
