import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isObject } from "./agentHookSync.js";
import { copilotConfiguredModel, isConcreteCopilotModel } from "./agentTrust.js";
import { finding, type DoctorFinding } from "./doctor.js";

/** Saved for the workspace only when nothing else is configured and the account can use it. */
export const DEFAULT_COPILOT_MODEL = "mai-code-2";

/** `policy` is null when Copilot reports none. */
export type CopilotModel = { id: string; policy: string | null };
export type CopilotAccess =
  /** `models` is null when Copilot could not list them, as when signed out. */
  | { status: "answered"; signedIn: boolean; models: CopilotModel[] | null }
  | { status: "failed"; reason: string };

export type CopilotAccessInput = {
  /** Starts Copilot. It is given a replacement home, or "" to keep the caller's, then Copilot's arguments. */
  launch: readonly [string, ...string[]];
  home?: string | null;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
};
export type CopilotAccessReader = (input: CopilotAccessInput) => Promise<CopilotAccess>;

const ACCESS_TIMEOUT_MS = 30_000;
const ACCESS_MAX_BYTES = 4 * 1024 * 1024;
const REQUESTS = ["auth.getStatus", "models.list"];

const frame = (id: number, method: string): string => {
  const body = JSON.stringify({ jsonrpc: "2.0", id, method, params: {} });
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
};

const interpret = (status: Record<string, unknown>, list: Record<string, unknown>): CopilotAccess => {
  if (!isObject(status.result) || typeof status.result.isAuthenticated !== "boolean") {
    return { status: "failed", reason: "its sign-in reply was not in the expected form" };
  }
  // The launcher gives Copilot its own sign-in, never the GitHub CLI's.
  const signedIn = status.result.isAuthenticated && status.result.authType !== "gh-cli";
  if (!isObject(list.result)) return { status: "answered", signedIn, models: null };
  const entries = list.result.models;
  if (!Array.isArray(entries) || !entries.every((entry) => isObject(entry) && isConcreteCopilotModel(entry.id))) {
    return { status: "failed", reason: "its model list was not in the expected form" };
  }
  return {
    status: "answered",
    signedIn,
    models: entries.map(({ id, policy }) => {
      const state = isObject(policy) ? policy.state : policy;
      return { id, policy: state === undefined || state === null ? null
        : typeof state === "string" && /^[\w-]{1,40}$/.test(state) ? state : "unknown" };
    })
  };
};

/**
 * Ask the installed Copilot CLI, without a prompt or a session, who is signed
 * in and which models that account has. Replies are never quoted in a reason.
 */
export const readCopilotAccess: CopilotAccessReader = async ({ launch, home, env, timeoutMs = ACCESS_TIMEOUT_MS }) => {
  if (home === null && !env.COPILOT_GITHUB_TOKEN?.trim()) {
    return { status: "failed", reason: "there is no home folder to sign in from, so COPILOT_GITHUB_TOKEN must be set" };
  }
  const scratch = mkdtempSync(join(tmpdir(), "coord-copilot-access-"));
  const childEnv: NodeJS.ProcessEnv = { ...env, ...(home ? { HOME: resolve(home) } : {}), GH_CONFIG_DIR: scratch };
  // As in the launcher, Copilot never sees the workspace's repository tokens.
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) Reflect.deleteProperty(childEnv, name);
  const [program, ...prefix] = launch;
  try {
    return await new Promise<CopilotAccess>((settle) => {
      const child = spawn(program, [...prefix, home === null ? scratch : "", "--headless", "--no-auto-update", "--stdio", "--log-dir", scratch],
        { cwd: scratch, env: childEnv, stdio: ["pipe", "pipe", "ignore"], detached: true });
      // It leads its own group, so anything it started stops with it.
      const stop = (): void => {
        try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
      };
      let answer: CopilotAccess | null = null, exited = false, received = 0, buffer = Buffer.alloc(0);
      let grace: NodeJS.Timeout | undefined;
      const replies = new Map<unknown, Record<string, unknown>>();
      const finish = (result: CopilotAccess, kill = true): void => {
        if (answer !== null) return;
        answer = result;
        clearTimeout(deadline);
        if (exited) return settle(result);
        // Copilot exits when its input closes. Allow that after a full answer.
        child.stdin.end();
        if (kill) stop();
        else grace = setTimeout(stop, 2_000);
      };
      const fail = (reason: string): void => finish({ status: "failed", reason });
      const deadline = setTimeout(() => fail("it did not answer in time"), timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        if (answer !== null) return;
        received += chunk.length;
        if (received > ACCESS_MAX_BYTES) return fail("its reply was too long");
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
          const end = buffer.indexOf("\r\n\r\n");
          if (end < 0) break;
          const length = Number(/^Content-Length: (\d+)$/im.exec(buffer.toString("latin1", 0, end))?.[1] ?? NaN);
          if (Number.isNaN(length)) return fail("its reply was not in the expected form");
          if (buffer.length < end + 4 + length) break;
          let message: unknown;
          try { message = JSON.parse(buffer.toString("utf8", end + 4, end + 4 + length)); }
          catch { return fail("its reply was not in the expected form"); }
          buffer = buffer.subarray(end + 4 + length);
          // Anything with a method is Copilot's own notification or request.
          if (isObject(message) && message.method === undefined) replies.set(message.id, message);
        }
        const [status, list] = [replies.get(1), replies.get(2)];
        if (status && list) finish(interpret(status, list), false);
      });
      child.stdin.on("error", () => { /* an early exit is reported below */ });
      child.on("error", () => { exited = true; fail("it could not be started"); });
      child.on("exit", () => {
        exited = true;
        clearTimeout(grace);
        stop();
        if (answer !== null) settle(answer);
        // Output can still arrive after the exit, but not after the close.
        else child.once("close", () => fail("it stopped before answering"));
      });
      REQUESTS.forEach((method, index) => child.stdin.write(frame(index + 1, method)));
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
};

export type CopilotReadiness = {
  /** The model Copilot would use, and where it was set. Null when it cannot be told. */
  model: { model: string; source: string } | null;
  /** Set only when nothing is configured and every check passed. */
  defaultModel?: string;
  findings: DoctorFinding[];
};

/**
 * Decide whether Copilot can start an issue. The model setting, the sign-in and
 * the account's access are separate decisions, so one run reports every problem.
 */
export const checkCopilotReadiness = async (input: {
  /** The workspace's own entry, which wins over the environment and Copilot's settings. */
  saved?: { model: unknown; source: string };
  home?: string | null;
  env: NodeJS.ProcessEnv;
  read: () => Promise<CopilotAccess>;
}): Promise<CopilotReadiness> => {
  const findings: DoctorFinding[] = [];
  const report = (message: string, remediation: string): void => { findings.push(finding("toolchain", "copilot", message, remediation)); };
  const retry = "then run the same `coord onboard` command again.";
  const access = await input.read();
  const signedIn = access.status === "answered" && access.signedIn;
  const models = access.status === "answered" ? access.models : null;
  const usable = models?.filter(({ policy }) => policy === null || policy === "enabled").map(({ id }) => id) ?? [];
  const choose = `Set a concrete model for copilot in the workspace config, COPILOT_MODEL or Copilot's settings.json ` +
    `(${usable.length ? `this account can use ${usable.join(", ")}` : "Copilot's `/model` lists them"}), ${retry}`;

  let configured: CopilotReadiness["model"] = null, problem = false;
  try {
    const { model, source } = input.saved ?? copilotConfiguredModel(input.home, input.env) ?? {};
    if (source !== undefined) {
      problem = !isConcreteCopilotModel(model);
      if (isConcreteCopilotModel(model)) configured = { model, source };
      else report(`The Copilot model ${JSON.stringify(model)} from ${source} is not a concrete model id.`, choose);
    }
  } catch (error) {
    problem = true;
    report(error instanceof Error ? error.message : String(error), `Repair the file, or set a concrete model in the workspace config, ${retry}`);
  }

  const chosen = configured?.model ?? DEFAULT_COPILOT_MODEL;
  if (access.status === "failed") {
    report(`Copilot gave no usable answer: ${access.reason}. Its sign-in and model access are unchecked.`,
      `Check that \`copilot\` starts and can reach GitHub, ${retry}`);
  } else if (!signedIn) {
    report("GitHub Copilot CLI is not signed in, or its sign-in has expired. Model access is unchecked.",
      input.env.COPILOT_GITHUB_TOKEN?.trim()
        ? `Replace COPILOT_GITHUB_TOKEN, or unset it and run \`copilot login\`, ${retry}`
        : `Run \`copilot login\`, ${retry}`);
  }
  if (input.env.COPILOT_PROVIDER_BASE_URL?.trim()) {
    // Copilot lists GitHub's models without contacting the provider.
    report("COPILOT_PROVIDER_BASE_URL selects a custom provider, and coord cannot verify that provider's model.",
      `Unset the COPILOT_PROVIDER_* variables, ${retry}`);
  } else if (signedIn && !problem) {
    const found = models?.find(({ id }) => id === chosen);
    if (models === null) report(`Copilot could not list its models, so access to ${chosen} is unchecked.`, `Check that Copilot can reach GitHub, ${retry}`);
    else if (found === undefined) report(`The Copilot model ${chosen} is not available to the signed-in account.`, choose);
    else if (found.policy !== null && found.policy !== "enabled") {
      report(`The Copilot model ${chosen} must be enabled before use (its policy is '${found.policy}').`,
        `Enable it in Copilot's \`/model\` list or your GitHub Copilot settings, or choose another model, ${retry}`);
    }
  }
  return {
    model: configured,
    ...(configured === null && findings.length === 0 ? { defaultModel: DEFAULT_COPILOT_MODEL } : {}),
    findings
  };
};
