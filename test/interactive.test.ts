import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startInteractiveSession, type InteractiveSession, type OwnerQuestion, type TerminalInput, type TerminalOutput } from "../src/interactive.js";

const sessions: InteractiveSession[] = [];
afterEach(() => { for (const session of sessions.splice(0)) session.close(); vi.useRealTimers(); });

const fixture = (tty = true) => {
  const input: TerminalInput = new PassThrough();
  const output: TerminalOutput = new PassThrough();
  input.isTTY = tty; output.isTTY = tty; input.isRaw = false;
  input.setRawMode = vi.fn((raw: boolean) => { input.isRaw = raw; });
  let printed = "";
  output.on("data", (chunk) => { printed += String(chunk); });
  let question: OwnerQuestion | null = null;
  const commands = { status: vi.fn(() => "status snapshot"), togglePause: vi.fn(() => "pause toggled"), attach: vi.fn(async () => {}),
    agents: () => ["claude", "codex"], drop: vi.fn(), holds: () => [{ id: "hold-1", agent: "codex", reason: "unobservable" }],
    releaseHold: vi.fn(), steer: vi.fn(), answer: vi.fn() };
  const controller = new AbortController();
  const stop = vi.fn(() => controller.abort());
  const session = startInteractiveSession({ input, output, commands, readQuestion: () => question, signal: controller.signal, stop });
  if (session) sessions.push(session);
  const send = async (text: string) => { input.emit("data", text); await session?.settled(); };
  return { input, output, commands, controller, stop, session, send, printed: () => printed,
    question: (value: OwnerQuestion | null) => { question = value; session?.print("workflow log"); } };
};

describe("foreground owner terminal", () => {
  it("responds to Return and unknown input without executing pasted controls", async () => {
    const f = fixture();
    const before = f.printed();
    await f.send("\r");
    expect(f.printed().slice(before.length)).toMatch(/^\n.*coord \[\? help\] > /s);
    await f.send("x");
    expect(f.printed()).toContain('Unknown command "x"');
    expect(f.printed()).toContain("not an immediate broadcast");
    await f.send("dqypn");
    expect(f.printed()).toContain('Unknown command "dqypn"');
    expect(f.commands.drop).not.toHaveBeenCalled();
    expect(f.commands.togglePause).not.toHaveBeenCalled();
  });

  it("requests a captured reminder and confirms four more sends for only a reminder-limit hold", async () => {
    const f = fixture();
    const request = vi.fn(() => "Reminder requested for captured action");
    Object.assign(f.commands, { reminders: () => [{ label: "codex", request }] });
    await f.send("n"); await f.send("1"); await f.send("\r");
    expect(request).toHaveBeenCalledOnce();
    expect(f.printed()).toContain("Reminder requested for captured action");
    expect(f.printed()).toContain("Select any configured agent");
    await f.send("?");
    expect(f.printed()).toContain("including during pauses and holds");
    expect(f.printed()).not.toContain("readiness checks and send limits still apply");
    f.commands.holds = () => [{ id: "captured", agent: "codex", reason: "nudge-loop" }];
    await f.send("r"); await f.send("1"); await f.send("\r");
    expect(f.commands.releaseHold).not.toHaveBeenCalled();
    expect(f.printed()).toContain("allow four more reminders");
    await f.send("n");
    expect(f.commands.releaseHold).not.toHaveBeenCalled();
    await f.send("r"); await f.send("1"); await f.send("\r");
    f.commands.holds = () => [];
    await f.send("y");
    expect(f.commands.releaseHold).toHaveBeenCalledWith("captured", true);
  });

  it("reminds all agents through each captured request without one refusal hiding another", async () => {
    const f = fixture();
    const refused = vi.fn(() => { throw new Error("That task is no longer current"); });
    const sent = vi.fn(() => "Reminder requested for codex");
    Object.assign(f.commands, { reminders: () => [{ label: "claude", request: refused }, { label: "codex", request: sent }] });
    await f.send("n");
    expect(f.printed()).toContain("[3] All agents");
    await f.send("3"); await f.send("\r");
    expect(refused).toHaveBeenCalledOnce();
    expect(sent).toHaveBeenCalledOnce();
    expect(f.printed()).toContain("coord: claude: That task is no longer current");
    expect(f.printed()).toContain("Reminder requested for codex");
    Object.assign(f.commands, { reminders: () => [{ label: "codex", request: sent }] });
    const before = f.printed().length;
    await f.send("n");
    expect(f.printed().slice(before)).not.toContain("All agents");
    await f.send("1"); await f.send("\r");
    Object.assign(f.commands, { reminders: () => [] });
    await f.send("n");
    expect(f.printed()).toContain("No configured agent is available to remind.");
  });

  it("sends /steer! text to the selected agents now without queueing it", async () => {
    const f = fixture();
    const claude = vi.fn(() => "Guidance requested for claude"), codex = vi.fn(() => "Guidance requested for codex");
    Object.assign(f.commands, { reminders: () => [{ label: "claude", request: claude }, { label: "codex", request: codex }] });
    const steer = async (line: string, choice: string) => {
      await f.send("/"); await f.send(line); await f.send("\r");
      await f.send(choice); await f.send("\r");
    };
    await steer("steer! stop and wait", "2");
    expect(claude).not.toHaveBeenCalled();
    expect(codex).toHaveBeenLastCalledWith("stop and wait");
    await steer("steer! read the issue", "3");
    for (const request of [claude, codex]) expect(request).toHaveBeenLastCalledWith("read the issue");
    // The longest accepted text is kept whole, typed or pasted.
    const longest = "x".repeat(2000);
    for (const line of [`steer! ${longest}`, `\x1b[200~steer! ${longest}\x1b[201~`]) {
      await steer(line, "2");
      expect(codex).toHaveBeenLastCalledWith(longest);
    }
    expect(f.commands.steer).not.toHaveBeenCalled();
    await f.send("/"); await f.send("steer!  "); await f.send("\r");
    expect(f.printed()).toContain("Usage: /steer");
    expect(codex).toHaveBeenCalledTimes(4);
  });

  it("does not touch input in non-TTY mode", () => {
    const f = fixture(false);
    expect(f.session).toBeNull();
    expect(f.input.setRawMode).not.toHaveBeenCalled();
    expect(f.input.listenerCount("data")).toBe(0);
    expect(f.printed()).toBe("");
  });

  it("routes controls, keeps editing across logs and ignores pasted destructive hotkeys", async () => {
    const f = fixture();
    for (const key of ["s", "p", " ", "a", "?", "h"]) await f.send(key);
    expect(f.commands.status).toHaveBeenCalledOnce();
    expect(f.commands.togglePause).toHaveBeenCalledTimes(2);
    expect(f.commands.attach).toHaveBeenCalledOnce();
    await f.send("dqyp");
    await f.send("\x1b[200~dqyp\x1b[201~");
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.commands.drop).not.toHaveBeenCalled();
    await f.send("/");
    await f.send("steer keep helperx");
    f.session!.print("tick completed\n");
    expect(f.printed()).toContain("tick completed\n\r\x1b[2K/steer keep helperx");
    await f.send("\x7f"); await f.send("\r");
    expect(f.commands.steer).toHaveBeenCalledWith("keep helper");
    await f.send("d"); await f.send("2\ny");
    expect(f.commands.drop).not.toHaveBeenCalled();
    await f.send("2"); await f.send("\r");
    expect(f.commands.drop).not.toHaveBeenCalled();
    await f.send("y");
    expect(f.commands.drop).toHaveBeenCalledWith("codex");
    await f.send("r"); await f.send("1"); await f.send("\r");
    expect(f.commands.releaseHold).toHaveBeenCalledWith("hold-1");
  });

  it("uses only allowed answers and captured question IDs, with explicit abandon confirmation", async () => {
    const f = fixture();
    const question = { id: "old", kind: "no-consensus", round: 2, allowedAnswers: ["retry", "abandon"] as const };
    f.question(question);
    expect(f.printed()).toContain("[1] retry\n  [2] abandon");
    await f.send("2"); await f.send("\r");
    expect(f.commands.answer).not.toHaveBeenCalled();
    // An external owner replaces the question during confirmation. The callback
    // must keep the old ID so the locked owner operation rejects it as stale.
    f.question({ ...question, id: "new" });
    f.commands.answer.mockImplementation((id: string) => { if (id === "old") throw new Error("stale question"); });
    await f.send("y");
    expect(f.commands.answer).toHaveBeenCalledWith("old", "abandon");
    expect(f.printed()).toContain("stale question");
    await f.send("1"); await f.send("\r");
    expect(f.commands.answer).toHaveBeenLastCalledWith("new", "retry");
  });

  it("contains nested and interrupted pastes and clears a wrapped edit", async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.send("\x1b[200~abc");
    await f.send("\x1b[200~q\x1b[201~");
    await vi.advanceTimersByTimeAsync(10000);
    await f.send("q");
    await f.send("\x1b[201~");
    expect(f.stop).not.toHaveBeenCalled();
    await f.send("/");
    await f.send("steer keep ");
    await f.send("\x1b[200~hello\x1b");
    await vi.advanceTimersByTimeAsync(60);
    await f.send("[201~");
    await f.send("\r");
    await f.send("s");
    expect(f.commands.steer).toHaveBeenCalledWith("keep hello");
    expect(f.commands.status).toHaveBeenCalledOnce();
    await f.send("/");
    await f.send("steer " + "a".repeat(58));
    f.output.columns = 40;
    f.session!.print("progress");
    expect(f.printed()).toContain("\x1b[A\r\x1b[2K");
    await f.send("\x1b[200~discard");
    await f.send("\x1b[335;0~");
    await f.send("\r");
    expect(f.commands.steer).toHaveBeenLastCalledWith("a".repeat(58));
    await f.send("q");
    await f.send("\r");
    expect(f.stop).toHaveBeenCalledTimes(1);
  });

  it("cancels edits on Escape and treats bracketed paste as text, never commands", async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.send("/"); await f.send("steer ");
    await f.send("\x1b[200~one\ntwo\x1b[201~");
    expect(f.commands.steer).not.toHaveBeenCalled();
    await f.send("\r");
    expect(f.commands.steer).toHaveBeenCalledWith("one two");
    await f.send("/"); await f.send("steer plain\nq");
    expect(f.commands.steer).toHaveBeenCalledTimes(1);
    expect(f.stop).not.toHaveBeenCalled();
    await f.send("\r");
    expect(f.commands.steer).toHaveBeenLastCalledWith("plain q");
    await f.send("/"); await f.send("steer discard"); await f.send("\x1b");
    await vi.advanceTimersByTimeAsync(40);
    await f.send("s");
    expect(f.commands.status).toHaveBeenCalledOnce();
    expect(f.commands.steer).toHaveBeenCalledTimes(2);
  });

  it("prompts on q with y, Enter, n, Esc, mistyped keys, paste and Ctrl-C", async () => {
    const f = fixture();
    await f.send("q");
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.printed()).toContain("Also close the agents? [y/N]");
    await f.send("x");
    expect(f.stop).not.toHaveBeenCalled();
    await f.send("q");
    expect(f.stop).not.toHaveBeenCalled();
    await f.send("yy");
    expect(f.stop).not.toHaveBeenCalled();
    await f.send("\x1b");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(f.stop).not.toHaveBeenCalled();
    await f.send("s");
    expect(f.commands.status).toHaveBeenCalledOnce();
    await f.send("q");
    await f.send("y");
    expect(f.stop).toHaveBeenCalledExactlyOnceWith("close");

    const f2 = fixture();
    await f2.send("q");
    await f2.send("n");
    expect(f2.stop).toHaveBeenCalledExactlyOnceWith("quit");

    const f3 = fixture();
    await f3.send("q");
    await f3.send("\x03");
    expect(f3.stop).toHaveBeenCalledExactlyOnceWith("interrupt");
  });

  it.each(["q", "\x03", "\x04", "end", "error", "abort", "SIGTERM"])("restores terminal and removes its listeners on %j", async (reason) => {
    const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    const f = fixture();
    expect(f.input.isRaw).toBe(true);
    if (reason === "abort") f.controller.abort();
    else if (reason === "end" || reason === "error") f.input.emit(reason);
    else if (reason === "SIGTERM") process.emit("SIGTERM");
    else if (reason === "q") { await f.send("q"); await f.send("\r"); }
    else await f.send(reason);
    expect(f.input.isRaw).toBe(false);
    expect(f.input.isPaused()).toBe(true);
    expect(f.input.listenerCount("data")).toBe(0);
    expect(f.input.listenerCount("end")).toBe(0);
    expect(f.input.listenerCount("error")).toBe(0);
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(before);
    expect(f.printed()).toContain("\x1b[?2004l");
    expect(f.stop).toHaveBeenCalledTimes(reason === "abort" ? 0 : 1);
    f.session!.close();
    expect(f.input.setRawMode).toHaveBeenCalledTimes(2);
  });
});
