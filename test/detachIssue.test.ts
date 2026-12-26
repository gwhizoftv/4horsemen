import { describe, expect, it } from "vitest";
import { detachAllOwnerUiSync, detachIssue, discoverCoordIssues } from "../src/detachIssue.js";
import type { TmuxResult, TmuxRunner } from "../src/tmux.js";

const ok = (stdout = ""): TmuxResult => ({ exitCode: 0, stdout, stderr: "" });

describe("detachIssue", () => {
  it("closes Terminal windows before killing tmux so titles still match", async () => {
    const order: string[] = [];
    const runner: TmuxRunner = async (args) => {
      if (args[0] === "list-sessions") return ok("coord-2\n");
      if (args[0] === "kill-session") {
        order.push(`kill:${args[2] ?? ""}`);
        return ok();
      }
      return ok();
    };
    await detachIssue({
      issue: 2,
      agentIds: ["claude"],
      tmuxRunner: runner,
      terminalCloser: (titles) => {
        order.push(`close:${titles.join(",")}`);
      },
      log: () => undefined
    });
    expect(order).toEqual(["close:coord-2/claude", "kill:coord-2"]);
  });

  it("kills issue tmux sessions and closes matching Terminal titles", async () => {
    const killed: string[] = [];
    const closed: string[] = [];
    const runner: TmuxRunner = async (args) => {
      if (args[0] === "list-sessions") {
        return ok("coord-2\ncoord-2-claude\ncoord-5\n");
      }
      if (args[0] === "kill-session") {
        killed.push(args[2] ?? "");
        return ok();
      }
      return ok();
    };
    const outcome = await detachIssue({
      issue: 2,
      agentIds: ["claude", "codex"],
      tmuxRunner: runner,
      terminalCloser: (titles) => {
        closed.push(...titles);
      },
      log: () => undefined
    });
    expect(outcome.killedSessions).toEqual(["coord-2", "coord-2-claude"]);
    expect(killed).toEqual(["coord-2", "coord-2-claude"]);
    expect(outcome.closedTerminalTitles).toEqual(["coord-2/claude", "coord-2/codex"]);
    expect(closed).toEqual(["coord-2/claude", "coord-2/codex"]);
    expect(outcome.terminalClose).toBe("closed");
  });

  it("dry-run lists sessions and titles without killing or closing", async () => {
    const killed: string[] = [];
    const closed: string[] = [];
    const runner: TmuxRunner = async (args) => {
      if (args[0] === "list-sessions") return ok("coord-2\n");
      if (args[0] === "kill-session") {
        killed.push(args[2] ?? "");
        return ok();
      }
      return ok();
    };
    const outcome = await detachIssue({
      issue: 2,
      agentIds: ["claude"],
      dryRun: true,
      tmuxRunner: runner,
      terminalCloser: (titles) => {
        closed.push(...titles);
      },
      log: () => undefined
    });
    expect(outcome.killedSessions).toEqual(["coord-2"]);
    expect(killed).toEqual([]);
    expect(closed).toEqual([]);
    expect(outcome.terminalClose).toBe("skipped");
  });

  it("detaches only the exact workspace-scoped manual UI, closing titles first", async () => {
    const order: string[] = [];
    const runner: TmuxRunner = async (args) => {
      if (args[0] === "list-sessions") {
        return ok(
          "coord-manual-abc12def00\n" +
            "coord-manual-abc12def00-claude\n" +
            "coord-manual-abc12def00-stale\n" +
            "coord-manual-def34abc00\n" +
            "coord-2\n"
        );
      }
      if (args[0] === "kill-session") order.push(`kill:${args[2] ?? ""}`);
      return ok();
    };
    const outcome = await detachIssue({
      issue: "manual",
      agentIds: ["claude"],
      terminalGroup: "abc12def00",
      tmuxRunner: runner,
      terminalCloser: (titles) => order.push(`close:${titles.join(",")}`),
      log: () => undefined
    });
    expect(order).toEqual([
      "close:coord-manual-abc12def00/claude",
      "kill:coord-manual-abc12def00",
      "kill:coord-manual-abc12def00-claude"
    ]);
    expect(outcome.killedSessions).toEqual([
      "coord-manual-abc12def00",
      "coord-manual-abc12def00-claude"
    ]);
  });

  /** Records what closed and what was killed, in order, for sessions given as `name:recorded viewer`. */
  const teardown = (sessions: readonly string[]) => {
    const order: string[] = [];
    const runner: TmuxRunner = async (args) => {
      if (args[0] === "list-sessions") return ok(sessions.map((row) => `${args[2]!.includes(":") ? row : row.split(":")[0]!}\n`).join(""));
      if (args[0] === "kill-session") order.push(`kill:${args[2] ?? ""}`);
      return ok();
    };
    const closer = (name: string) => (titles: readonly string[]) => void order.push(`${name}:${titles.join(",")}`);
    return { order, options: { tmuxRunner: runner, agentIds: ["claude", "codex"], log: () => undefined }, closer };
  };

  it("closes an issue's browser views before its sessions, whichever viewer opened them", async () => {
    const { order, options, closer } = teardown(["coord-2:", "coord-2-_xterm-claude:", "coord-2-_fallback-codex:", "coord-20:"]);
    const kills = ["kill:coord-2", "kill:coord-2-_xterm-claude", "kill:coord-2-_fallback-codex"];
    const browser = "browser:coord-2/claude,coord-2/codex";
    expect(await detachIssue({ ...options, issue: 2, viewer: "xterm", browserCloser: closer("browser") }))
      .toMatchObject({ viewer: "xterm", terminalClose: "closed", closedTerminalTitles: ["coord-2/claude", "coord-2/codex"] });
    expect(order.splice(0)).toEqual([browser, ...kills]);
    // A one-off --owner-ui xterm leaves a page behind for an issue that uses Terminal, or nothing.
    await detachIssue({ ...options, issue: 2, viewer: "terminal", terminalCloser: closer("terminal"), browserCloser: closer("browser") });
    expect(order.splice(0)).toEqual(["terminal:coord-2/claude,coord-2/codex", browser, ...kills]);
    expect(await detachIssue({ ...options, issue: 2, viewer: "none", browserCloser: closer("browser") }))
      .toMatchObject({ viewer: "none", terminalClose: "skipped", closedTerminalTitles: [] });
    expect(order.splice(0)).toEqual([browser, ...kills]);
    // A daemon that does not answer never keeps the sessions alive, and a dry run touches nothing.
    expect(await detachIssue({ ...options, issue: 2, viewer: "xterm", browserCloser: () => { throw new Error("no answer"); } }))
      .toMatchObject({ terminalClose: "failed", terminalError: "no answer" });
    expect(order.splice(0)).toEqual(kills);
    await detachIssue({ ...options, issue: 2, viewer: "xterm", dryRun: true, browserCloser: closer("browser") });
    expect(order).toEqual([]);
  });

  it("also closes Terminal windows that a one-off override opened beside the browser", async () => {
    const { order, options, closer } = teardown(["coord-2:", "coord-2-claude:", "coord-2-_xterm-codex:"]);
    await detachIssue({ ...options, issue: 2, viewer: "xterm", terminalCloser: closer("close") });
    expect(order.slice(0, 2)).toEqual(["close:coord-2/claude,coord-2/codex", "close:coord-2/claude"]);
  });

  it("closes the viewer manual mode was opened with, not the one the workspace now prefers", async () => {
    const own = "coord-manual-abc12def00";
    const { order, options, closer } = teardown(["coord-manual-def34abc00:none", `${own}:xterm`, `${own}-_xterm-claude:xterm`]);
    const manual = { ...options, issue: "manual" as const, terminalGroup: "abc12def00", browserCloser: closer("browser") };
    expect(await detachIssue({ ...manual, viewer: "terminal" })).toMatchObject({ viewer: "xterm" });
    expect(order).toEqual([`browser:${own}/claude,${own}/codex`, `kill:${own}`, `kill:${own}-_xterm-claude`]);
    // The links remember the choice when the session itself is gone.
    const surviving = teardown(["coord-manual-def34abc00:none", `${own}-_xterm-claude:xterm`]);
    expect(await detachIssue({ ...manual, tmuxRunner: surviving.options.tmuxRunner, viewer: "none" })).toMatchObject({ viewer: "xterm" });
  });

  it("refuses unscoped manual teardown", async () => {
    await expect(
      detachIssue({ issue: "manual", agentIds: ["claude"], tmuxRunner: async () => ok(), log: () => undefined })
    ).rejects.toThrow("workspace group id");
  });
});

describe("detachAllOwnerUiSync", () => {
  it("discovers issues from tmux only when a namespace scopes the names", () => {
    expect(discoverCoordIssues(["coord-1", "coord-1-claude", "coord-2-cursor", "other"])).toEqual([1, 2]);
    const killed: string[] = [];
    const closed: string[] = [];
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude", "cursor"],
      tmuxNamespace: "abc12def00",
      listSessions: () => ["coord-1-abc12def00", "coord-1-abc12def00-claude", "coord-1-abc12def00-cursor"],
      killSession: (name) => {
        killed.push(name);
      },
      terminalCloser: (titles) => {
        closed.push(...titles);
      },
      log: () => undefined
    });
    expect(killed).toEqual(["coord-1-abc12def00", "coord-1-abc12def00-claude", "coord-1-abc12def00-cursor"]);
    expect(outcome.killedSessions).toEqual(killed);
    expect(closed).toEqual(["coord-1-abc12def00/claude", "coord-1-abc12def00/cursor"]);
    expect(outcome.terminalClose).toBe("closed");
  });

  it("does not kill another product's un-namespaced sessions when issues are listed", () => {
    const killed: string[] = [];
    const closed: string[] = [];
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude", "codex", "cursor", "antigravity"],
      terminalGroup: "625172f2b5",
      issues: [1],
      listSessions: () => [
        "coord-1",
        "coord-1-claude",
        "coord-385",
        "coord-385-claude",
        "coord-385-codex",
        "coord-385-cursor",
        "coord-385-antigravity"
      ],
      killSession: (name) => {
        killed.push(name);
      },
      terminalCloser: (titles) => {
        closed.push(...titles);
      },
      log: () => undefined
    });
    expect(outcome.killedSessions).toEqual(["coord-1", "coord-1-claude"]);
    expect(closed).toEqual([
      "coord-1-625172f2b5/claude",
      "coord-1-625172f2b5/codex",
      "coord-1-625172f2b5/cursor",
      "coord-1-625172f2b5/antigravity"
    ]);
    expect(closed.join(" ")).not.toContain("coord-385");
  });

  it("does not discover un-namespaced coord sessions when no issue list is given", () => {
    const killed: string[] = [];
    const closed: string[] = [];
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude", "cursor"],
      listSessions: () => ["coord-385", "coord-385-claude"],
      killSession: (name) => {
        killed.push(name);
      },
      terminalCloser: (titles) => {
        closed.push(...titles);
      },
      log: () => undefined
    });
    expect(killed).toEqual([]);
    expect(closed).toEqual([]);
    expect(outcome.killedSessions).toEqual([]);
    expect(outcome.terminalClose).toBe("skipped");
  });

  it("closes only unique grouped title ids when terminalGroup is set", () => {
    const closed: string[] = [];
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude", "cursor"],
      terminalGroup: "abc12def00",
      issues: [1],
      listSessions: () => ["coord-1", "coord-1-claude"],
      killSession: () => undefined,
      terminalCloser: (titles) => {
        closed.push(...titles);
      },
      log: () => undefined
    });
    expect(closed).toEqual(["coord-1-abc12def00/claude", "coord-1-abc12def00/cursor"]);
    expect(closed).not.toContain("claude");
    expect(closed).not.toContain("coord-1/claude");
    expect(outcome.terminalClose).toBe("closed");
  });

  it("does not close Terminal windows when no tmux sessions remain", () => {
    const closed: string[] = [];
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude", "cursor"],
      listSessions: () => [],
      killSession: () => undefined,
      terminalCloser: (titles) => {
        closed.push(...titles);
      },
      log: () => undefined
    });
    expect(outcome.killedSessions).toEqual([]);
    expect(closed).toEqual([]);
    expect(outcome.closedTerminalTitles).toEqual([]);
    expect(outcome.terminalClose).toBe("skipped");
  });

  it("does not discover or kill live tmux when injectors are omitted under Vitest", () => {
    expect(process.env.VITEST).toBeTruthy();
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude", "cursor", "antigravity"],
      log: () => undefined
    });
    expect(outcome.killedSessions).toEqual([]);
    expect(outcome.closedTerminalTitles).toEqual([]);
    expect(outcome.terminalClose).toBe("skipped");
  });

  it("tears down exact manual UI with no issue directories", () => {
    const killed: string[] = [];
    const closed: string[] = [];
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude", "codex"],
      terminalGroup: "abc12def00",
      issues: [],
      includeManual: true,
      listSessions: () => [
        "coord-manual-abc12def00",
        "coord-manual-abc12def00-claude",
        "coord-manual-def34abc00",
        "coord-8"
      ],
      killSession: (name) => killed.push(name),
      terminalCloser: (titles) => closed.push(...titles),
      log: () => undefined
    });
    expect(killed).toEqual(["coord-manual-abc12def00", "coord-manual-abc12def00-claude"]);
    expect(closed).toEqual([
      "coord-manual-abc12def00/claude",
      "coord-manual-abc12def00/codex"
    ]);
    expect(outcome.killedSessions).toEqual(killed);
  });

  it("closes each issue in its own viewer before killing any session", () => {
    const order: string[] = [];
    const run = (dryRun: boolean) => detachAllOwnerUiSync({
      agentIds: ["claude"], terminalGroup: "abc12def00", issues: [1, 2, 3], includeManual: true, dryRun, log: () => undefined,
      listSessions: () => ["coord-1", "coord-2", "coord-manual-abc12def00", "coord-manual-def34abc00"],
      listViewers: () => "coord-manual-def34abc00:none\ncoord-manual-abc12def00:xterm\n",
      killSession: (name) => void order.push(`kill:${name}`),
      viewerOf: (key) => key === 1 ? "xterm" : key === 2 ? "terminal" : "none",
      terminalCloser: (titles) => void order.push(`terminal:${titles.join(",")}`),
      browserCloser: (titles) => void order.push(`browser:${titles.join(",")}`)
    });
    run(true);
    expect(order).toEqual([]);
    const title = (key: string) => `coord-${key}-abc12def00/claude`;
    expect(run(false)).toMatchObject({ terminalClose: "closed", closedTerminalTitles: [title("2"), title("1"), title("manual")] });
    expect(order).toEqual([`terminal:${title("2")}`, `browser:${title("1")},${title("manual")}`, `browser:${title("2")},${title("3")}`,
      "kill:coord-1", "kill:coord-2", "kill:coord-manual-abc12def00"]);
  });

  it("reports manual teardown without mutating in dry-run mode", () => {
    const killed: string[] = [];
    const closed: string[] = [];
    const logs: string[] = [];
    const outcome = detachAllOwnerUiSync({
      agentIds: ["claude"],
      terminalGroup: "abc12def00",
      issues: [],
      includeManual: true,
      dryRun: true,
      listSessions: () => ["coord-manual-abc12def00"],
      killSession: (name) => killed.push(name),
      terminalCloser: (titles) => closed.push(...titles),
      log: (message) => logs.push(message)
    });
    expect(outcome.killedSessions).toEqual(["coord-manual-abc12def00"]);
    expect(killed).toEqual([]);
    expect(closed).toEqual([]);
    expect(logs.join(" ")).toContain("would close");
    expect(logs.join(" ")).toContain("would kill");
  });
});

describe("detachIssue Vitest safety", () => {
  it("does not call live tmux when tmuxRunner is omitted under Vitest", async () => {
    expect(process.env.VITEST).toBeTruthy();
    const outcome = await detachIssue({
      issue: 99,
      agentIds: ["claude"],
      log: () => undefined
    });
    expect(outcome.killedSessions).toEqual([]);
    expect(outcome.terminalClose).toBe("unsupported");
  });
});
