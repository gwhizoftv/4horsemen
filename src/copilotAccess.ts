import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { agentCopilotHome, copilotConfiguredModel } from "./agentTrust.js";
import { finding, type DoctorFinding } from "./doctor.js";
import { withoutAmbientTokens } from "./githubAuth.js";

export const launcherLibrary = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts/lib/launcher.sh");
export const maintenanceSetup = 'set -euo pipefail\n. "$1"\nlauncher_environment "$2" "$3" "$(dirname "$1")/node-runtime.sh" >/dev/null\n' +
  'if [[ -n "$coord_agent_node" ]]; then export PATH="$(dirname "$coord_agent_node"):$PATH"; fi\n';

export const COPILOT_MODEL_PATTERN = /^[A-Za-z0-9][^\s\p{Cc}]*$/u;
const defaultModel = "mai-code-2";
const authSchema = z.object({ isAuthenticated: z.boolean(), authType: z.string().optional() });
const modelsSchema = z.object({ models: z.array(z.object({
  id: z.string().regex(COPILOT_MODEL_PATTERN),
  policy: z.object({ state: z.string().regex(/^[A-Za-z_-]+$/) }).optional()
})) });
type Access = { authenticated: false } | ({ authenticated: true } & z.infer<typeof modelsSchema>) |
  { unavailable: string };
type Query = { home?: string | null; env: NodeJS.ProcessEnv; timeoutMs?: number };
export type CopilotAccessReader = (query: Query) => Promise<Access>;

function frame(id: number, method: string) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, method, params: {} });
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

// Two read-only requests to Copilot's stdio server. Never start a session, send
// a prompt, or forward errors or stderr that may contain account information.
function queryCopilot(cwd: string, env: NodeJS.ProcessEnv, isolated: boolean, timeout: number): Promise<Access> {
  return new Promise(resolve => {
    const script = maintenanceSetup + 'unset COPILOT_ALLOW_ALL COPILOT_AGENT_SESSION_ID COPILOT_HOOK_DEPTH\n' +
      (isolated ? 'export HOME="$GH_CONFIG_DIR" COPILOT_HOME="$GH_CONFIG_DIR"\n' : "") +
      'shift 3\nexec "${coord_agent_cmd[@]}" "$@"';
    const child = spawn("bash", ["-c", script, "coord-copilot-access", launcherLibrary, "copilot", "copilot",
      "--headless", "--no-auto-update", "--stdio", "--log-dir", cwd], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    let answer: Access | undefined;
    let force: NodeJS.Timeout | undefined;
    const finish = (result: Access) => {
      if (answer) return;
      answer = result;
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill("SIGTERM");
      force = setTimeout(() => child.kill("SIGKILL"), 500);
    };
    const timer = setTimeout(() => finish({ unavailable: "Copilot timed out." }), timeout);
    const failed = { unavailable: "Copilot could not complete the account query." };
    child.on("error", () => finish(failed));
    child.stdin.on("error", () => finish(failed));
    child.stdout.on("error", () => finish(failed));
    child.on("close", () => {
      clearTimeout(timer);
      clearTimeout(force);
      resolve(answer ?? failed);
    });
    let pending = Buffer.alloc(0);
    let bytes = 0;
    let authenticated = false;
    let catalog: unknown;
    const malformed = { unavailable: "Copilot sent an invalid response." };
    child.stdout.on("data", (chunk: Buffer) => {
      if (answer) return;
      bytes += chunk.length;
      if (bytes > 2 * 1024 * 1024) return finish({ unavailable: "Copilot exceeded the response limit." });
      pending = Buffer.concat([pending, chunk]);
      while (!answer) {
        const end = pending.indexOf("\r\n\r\n");
        if (end < 0) return;
        const size = Number(/^Content-Length:\s*(\d+)\s*$/im.exec(pending.toString("ascii", 0, end))?.[1]);
        if (!Number.isSafeInteger(size) || !size || size > 2 * 1024 * 1024) return finish(malformed);
        const start = end + 4;
        if (pending.length < start + size) return;
        try {
          const reply = JSON.parse(pending.toString("utf8", start, start + size));
          pending = pending.subarray(start + size);
          if (reply.jsonrpc !== "2.0") return finish(malformed);
          if (reply.id === 1) {
            if (reply.error) return finish(failed);
            const auth = authSchema.parse(reply.result);
            if (!auth.isAuthenticated || auth.authType === "gh-cli") return finish({ authenticated: false });
            authenticated = true;
          } else if (reply.id === 2) {
            // Wait for auth even if models.list fails first when signed out.
            catalog = reply.error ? null : reply.result;
          }
          if (authenticated && catalog !== undefined) {
            if (catalog === null) return finish({ unavailable: "Copilot could not list models. Check copilot login." });
            return finish({ authenticated: true, ...modelsSchema.parse(catalog) });
          }
        } catch { return finish(malformed); }
      }
    });
    child.stdin.write(frame(1, "auth.getStatus") + frame(2, "models.list"));
  });
}

export const readCopilotAccess: CopilotAccessReader = async ({ home, env, timeoutMs = 15_000 }) => {
  if (home === null && !env.COPILOT_GITHUB_TOKEN?.trim()) {
    return { unavailable: "No Copilot home. Supply COPILOT_GITHUB_TOKEN." };
  }
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "coord-copilot-access-"));
  try {
    const owner = resolve(home ?? env.HOME ?? homedir());
    return await queryCopilot(cwd, {
      ...withoutAmbientTokens(env), HOME: owner, COPILOT_HOME: agentCopilotHome(owner, env),
      GH_CONFIG_DIR: cwd, GH_PROMPT_DISABLED: "1"
    }, home === null, timeoutMs);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
};

export async function checkCopilotReadiness(input: Query & {
  read?: CopilotAccessReader; saved?: unknown; invalidConfig?: boolean;
}) {
  const { home, env, saved, read = readCopilotAccess } = input;
  const findings: DoctorFinding[] = [];
  const report = (message: string, remedy: string) => findings.push(finding("toolchain", "copilot", message, remedy));
  const choose = "Choose a concrete id with Copilot's /model. Update the Copilot agents[].model in config.json, COPILOT_MODEL or settings.json.";
  let selected: { model: string; source: string } | undefined;
  let useDefault = false;
  try {
    const configured = saved !== undefined ? { model: saved, source: "workspace config.json" } : copilotConfiguredModel(home, env);
    if (configured) {
      const { model, source } = configured;
      if (typeof model !== "string" || !COPILOT_MODEL_PATTERN.test(model) || model.toLowerCase() === "auto") {
        report(`Invalid Copilot model in ${source}. Automatic selection (auto) is unsupported.`, choose);
      } else selected = { model, source };
    } else if (!input.invalidConfig) {
      selected = { model: defaultModel, source: "coord default" };
      useDefault = true;
    }
  } catch (error) { report((error as Error).message, choose); }

  if (env.COPILOT_PROVIDER_BASE_URL?.trim()) {
    report("Copilot custom provider model access was not verified. GitHub's list cannot confirm provider access.",
      "Unset COPILOT_PROVIDER_BASE_URL and provider variables, then rerun coord onboard.");
  } else if (home === null && !env.COPILOT_GITHUB_TOKEN?.trim()) {
    report("No Copilot home. Sign-in and model access are unchecked.", "Supply COPILOT_GITHUB_TOKEN and rerun coord onboard.");
  } else {
    let result: Access;
    try { result = await read({ home, env }); }
    catch { result = { unavailable: "Copilot account query failed." }; }
    if ("unavailable" in result) {
      report(`${result.unavailable} Copilot sign-in and model access are unchecked.`,
        "Check copilot login and the installed CLI, then retry coord onboard.");
    } else if (!result.authenticated) {
      report("Copilot is not signed in or its credentials expired. Model access is unchecked.",
        (env.COPILOT_GITHUB_TOKEN?.trim() ? "Replace COPILOT_GITHUB_TOKEN or unset it and run copilot login." : "Run copilot login.") +
        " Then rerun coord onboard.");
    } else if (selected) {
      const match = result.models.find(m => m.id === selected.model);
      if (!match) {
        const allowed = result.models.filter(m => (!m.policy || m.policy.state === "enabled") && m.id.toLowerCase() !== "auto");
        report(`Copilot model ${selected.model} is unavailable. Usable models include ${allowed.map(m => m.id).join(", ") || "none"}.`, choose);
      } else if (match.policy && match.policy.state !== "enabled") {
        report(`Copilot model ${selected.model} has policy ${match.policy.state}.`, `Enable it first or choose another model. ${choose}`);
      }
    }
  }
  return { findings, selected, defaultToSave: !findings.length && useDefault ? defaultModel : undefined };
}
