import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isObject } from "./agentHookSync.js";
import { copilotConfiguredModel, type ConfiguredCopilotModel } from "./agentTrust.js";
import { DOCTOR_CODES, type DoctorFinding } from "./doctor.js";

/**
 * One-shot, read-only Copilot CLI sign-in and model-access check for
 * `coord onboard` (#404). Speaks byte-counted `Content-Length` JSON-RPC over
 * `copilot --headless --no-auto-update --stdio`, strips repository tokens,
 * redirects logs and `GH_CONFIG_DIR` to a private temp directory that is always
 * removed, and never echoes raw replies into diagnostics.
 */

export const COPILOT_DEFAULT_MODEL = "mai-code-2";
export const COPILOT_MODEL_PATTERN = /^[A-Za-z0-9][^\s\p{Cc}]*$/u;
export const COPILOT_ACCESS_TIMEOUT_MS = 15_000;
export const COPILOT_ACCESS_MAX_BYTES = 1024 * 1024;

const defaultInstallRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type CopilotModelInfo = {
  id: string;
  policyState?: string;
};

export type CopilotAccessResult =
  | {
      status: "ok";
      isAuthenticated: boolean;
      authType: string | null;
      login: string | null;
      models: CopilotModelInfo[];
      modelsError: string | null;
    }
  | {
      status: "unavailable";
      reason: string;
      notFound?: boolean;
      noHomeToken?: boolean;
    };

export type CopilotAccessOptions = {
  home?: string | null;
  env?: NodeJS.ProcessEnv;
  installRoot?: string;
  timeoutMs?: number;
  maxBytes?: number;
};

export type CopilotAccessReader = (options: CopilotAccessOptions) => Promise<CopilotAccessResult>;

const STRIPPED_ENV_KEYS = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "COPILOT_ALLOW_ALL",
  "COPILOT_AGENT_SESSION_ID",
  "COPILOT_HOOK_DEPTH"
] as const;

const resolveCopilotCommand = (
  installRoot: string,
  cwd: string,
  home: string | null | undefined,
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): { ok: true; argv: string[] } | { ok: false; reason: string; notFound?: boolean } => {
  const library = join(installRoot, "scripts", "lib", "launcher.sh");
  const lookupEnv: NodeJS.ProcessEnv = { ...env };
  if (home !== null && home !== undefined) {
    lookupEnv.HOME = resolve(home);
  } else if (lookupEnv.HOME === undefined) {
    lookupEnv.HOME = "";
  }
  const script = [
    "set -euo pipefail",
    '. "$1"',
    'launcher_environment copilot copilot "$(dirname "$1")/node-runtime.sh" >/dev/null',
    'printf "%s\\0" "${coord_agent_cmd[@]}"'
  ].join("\n");
  const found = spawnSync("bash", ["-c", script, "coord-copilot-access-lookup", library], {
    cwd,
    env: lookupEnv,
    encoding: "utf8",
    timeout: Math.min(timeoutMs, 5_000)
  });
  if (found.error) {
    const code = (found.error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      reason: code === "ETIMEDOUT"
        ? "timed out locating GitHub Copilot CLI"
        : "failed to run launcher executable lookup for GitHub Copilot CLI"
    };
  }
  if ((found.status ?? 1) !== 0) {
    const stderr = found.stderr ?? "";
    if (stderr.includes("was not found")) {
      return {
        ok: false,
        reason: "GitHub Copilot CLI (`copilot`) was not found on PATH (including ~/.local/bin)",
        notFound: true
      };
    }
    return {
      ok: false,
      reason: "could not resolve GitHub Copilot CLI executable through the launcher environment"
    };
  }
  const argv = (found.stdout ?? "").split("\0").filter((part) => part !== "");
  if (argv.length === 0) {
    return {
      ok: false,
      reason: "GitHub Copilot CLI (`copilot`) was not found on PATH (including ~/.local/bin)",
      notFound: true
    };
  }
  return { ok: true, argv };
};

const encodeJsonRpcFrame = (payload: Record<string, unknown>): Buffer => {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
};

type ParsedAuth = { isAuthenticated: boolean; authType: string | null; login: string | null };

const parseAuthResult = (value: unknown): ParsedAuth | null => {
  if (!isObject(value) || typeof value.isAuthenticated !== "boolean") return null;
  const authType = typeof value.authType === "string" && value.authType.trim() !== "" ? value.authType.trim() : null;
  const login = typeof value.login === "string" && value.login.trim() !== "" ? value.login.trim() : null;
  const isAuthenticated = value.isAuthenticated && authType !== "gh-cli";
  return { isAuthenticated, authType, login };
};

const parseModelsResult = (value: unknown): CopilotModelInfo[] | null => {
  if (!isObject(value) || !Array.isArray(value.models)) return null;
  const models: CopilotModelInfo[] = [];
  for (const item of value.models) {
    if (!isObject(item) || typeof item.id !== "string" || item.id.trim() === "") return null;
    let policyState: string | undefined;
    if (item.policy !== undefined && item.policy !== null) {
      if (!isObject(item.policy) || typeof item.policy.state !== "string" || item.policy.state.trim() === "") {
        policyState = "invalid";
      } else {
        policyState = item.policy.state.trim();
      }
    }
    models.push({ id: item.id.trim(), ...(policyState === undefined ? {} : { policyState }) });
  }
  return models;
};

export const readCopilotAccess = (options: CopilotAccessOptions = {}): Promise<CopilotAccessResult> =>
  new Promise((resolvePromise) => {
    const env = options.env ?? process.env;
    const timeoutMs = options.timeoutMs ?? COPILOT_ACCESS_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? COPILOT_ACCESS_MAX_BYTES;
    const token = (env.COPILOT_GITHUB_TOKEN ?? "").trim();

    if (options.home === null && token === "") {
      resolvePromise({
        status: "unavailable",
        reason: "no owner home is configured and COPILOT_GITHUB_TOKEN is not set",
        noHomeToken: true
      });
      return;
    }

    const tempDir = mkdtempSync(join(tmpdir(), "coord-copilot-access-"));
    chmodSync(tempDir, 0o700);
    const cleanupTemp = (): void => {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* best effort cleanup */
      }
    };

    const resolved = resolveCopilotCommand(
      options.installRoot ?? defaultInstallRoot,
      tempDir,
      options.home,
      env,
      timeoutMs
    );
    if (!resolved.ok) {
      cleanupTemp();
      resolvePromise({
        status: "unavailable",
        reason: resolved.reason,
        ...(resolved.notFound ? { notFound: true } : {})
      });
      return;
    }

    const logDir = join(tempDir, "logs");
    const ghConfigDir = join(tempDir, "gh-config");
    mkdirSync(logDir, { recursive: true, mode: 0o700 });
    mkdirSync(ghConfigDir, { recursive: true, mode: 0o700 });

    const childEnv: NodeJS.ProcessEnv = { ...env };
    for (const key of STRIPPED_ENV_KEYS) delete childEnv[key];
    childEnv.COPILOT_AUTO_UPDATE = "false";
    childEnv.COPILOT_DISABLE_LOGIN_SHELL_ENV = "1";
    childEnv.GH_CONFIG_DIR = ghConfigDir;
    if (options.home === null) {
      const isolatedHome = join(tempDir, "home");
      mkdirSync(isolatedHome, { recursive: true, mode: 0o700 });
      childEnv.HOME = isolatedHome;
      childEnv.COPILOT_HOME = isolatedHome;
    } else if (options.home !== undefined) {
      childEnv.HOME = resolve(options.home);
    }

    const [command, ...prefixArgs] = resolved.argv;
    const args = [...prefixArgs, "--headless", "--no-auto-update", "--stdio", "--log-dir", logDir];
    const startedAt = Date.now();
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command!, args, {
        cwd: tempDir,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"]
      });
    } catch {
      cleanupTemp();
      resolvePromise({ status: "unavailable", reason: "failed to start GitHub Copilot CLI" });
      return;
    }

    let closed = false;
    let settled = false;
    let totalBytes = 0;
    let stdoutBuf: Buffer = Buffer.alloc(0);
    let authAnswer: ParsedAuth | null = null;
    let modelsAnswer: { models: CopilotModelInfo[]; error: string | null } | null = null;
    let outcome: CopilotAccessResult | null = null;
    const timers: NodeJS.Timeout[] = [];

    const settle = (): void => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      child.stdout?.removeAllListeners();
      child.stderr?.removeAllListeners();
      child.stdin?.removeAllListeners();
      child.removeAllListeners();
      cleanupTemp();
      resolvePromise(outcome ?? { status: "unavailable", reason: "Copilot CLI ended without answering" });
    };

    const remaining = (): number => Math.max(0, timeoutMs - (Date.now() - startedAt));

    const finish = (result: CopilotAccessResult): void => {
      if (outcome !== null) return;
      outcome = result;
      try {
        child.stdin?.end();
      } catch {
        /* ignore EPIPE */
      }
      if (closed || child.pid === undefined) {
        closed = true;
        settle();
        return;
      }
      try {
        child.kill("SIGTERM");
      } catch {
        /* already dead */
      }
      const killWait = Math.min(500, Math.max(50, Math.floor(remaining() / 2)));
      timers.push(setTimeout(() => {
        if (!closed) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* already dead */
          }
        }
      }, killWait));
      timers.push(setTimeout(settle, Math.max(killWait + 100, remaining())));
    };

    const maybeComplete = (): void => {
      if (authAnswer === null || modelsAnswer === null) return;
      finish({
        status: "ok",
        isAuthenticated: authAnswer.isAuthenticated,
        authType: authAnswer.authType,
        login: authAnswer.login,
        models: modelsAnswer.models,
        modelsError: modelsAnswer.error
      });
    };

    const handleMessage = (raw: unknown): void => {
      if (!isObject(raw)) {
        finish({ status: "unavailable", reason: "Copilot CLI returned a malformed JSON-RPC message" });
        return;
      }
      const id = raw.id;
      if (id === undefined || id === null) return; // Ignore server notifications.
      if (id === 1) {
        if (raw.error !== undefined) {
          finish({ status: "unavailable", reason: "Copilot CLI auth.getStatus returned an error" });
          return;
        }
        const parsed = parseAuthResult(raw.result);
        if (parsed === null) {
          finish({ status: "unavailable", reason: "Copilot CLI returned an invalid auth.getStatus response" });
          return;
        }
        authAnswer = parsed;
        maybeComplete();
        return;
      }
      if (id === 2) {
        if (raw.error !== undefined) {
          const code = isObject(raw.error) && typeof raw.error.code === "number" && Number.isInteger(raw.error.code)
            ? `JSON-RPC error ${raw.error.code}`
            : "JSON-RPC error";
          modelsAnswer = { models: [], error: code };
          maybeComplete();
          return;
        }
        const parsed = parseModelsResult(raw.result);
        if (parsed === null) {
          finish({ status: "unavailable", reason: "Copilot CLI returned a malformed models.list response" });
          return;
        }
        modelsAnswer = { models: parsed, error: null };
        maybeComplete();
      }
    };

    const drainFrames = (): void => {
      while (outcome === null) {
        const sepIdx = stdoutBuf.indexOf("\r\n\r\n");
        if (sepIdx < 0) return;
        const headerBlock = stdoutBuf.subarray(0, sepIdx).toString("ascii");
        let contentLength: number | null = null;
        for (const line of headerBlock.split("\r\n")) {
          const match = /^content-length\s*:\s*(\d+)\s*$/i.exec(line);
          if (match !== null) {
            contentLength = Number(match[1]);
          }
        }
        if (contentLength === null || !Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > maxBytes) {
          finish({ status: "unavailable", reason: "Copilot CLI returned an invalid Content-Length frame header" });
          return;
        }
        const bodyStart = sepIdx + 4;
        const bodyEnd = bodyStart + contentLength;
        if (stdoutBuf.length < bodyEnd) return;
        const bodyBytes = stdoutBuf.subarray(bodyStart, bodyEnd);
        stdoutBuf = stdoutBuf.subarray(bodyEnd);
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyBytes.toString("utf8")) as unknown;
        } catch {
          finish({ status: "unavailable", reason: "Copilot CLI returned invalid JSON in a JSON-RPC frame" });
          return;
        }
        handleMessage(parsed);
      }
    };

    const reserve = Math.min(2_000, Math.max(50, Math.floor(timeoutMs / 4)));
    const readBudget = Math.max(50, timeoutMs - reserve);
    timers.push(setTimeout(() => {
      finish({ status: "unavailable", reason: `Copilot CLI did not respond within ${timeoutMs} ms` });
    }, readBudget));

    child.on("error", () => {
      closed = true;
      finish({ status: "unavailable", reason: "failed to run GitHub Copilot CLI" });
    });

    child.on("close", () => {
      closed = true;
      if (outcome === null) {
        if (authAnswer !== null && !authAnswer.isAuthenticated) {
          outcome = {
            status: "ok",
            isAuthenticated: false,
            authType: authAnswer.authType,
            login: authAnswer.login,
            models: [],
            modelsError: modelsAnswer?.error ?? "not authenticated"
          };
        } else {
          outcome = { status: "unavailable", reason: "Copilot CLI exited before answering sign-in and model queries" };
        }
      }
      settle();
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (outcome !== null) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        finish({ status: "unavailable", reason: "Copilot CLI output exceeded the size limit" });
        return;
      }
      stdoutBuf = stdoutBuf.length === 0 ? chunk : Buffer.concat([stdoutBuf, chunk]);
      drainFrames();
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (outcome !== null) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        finish({ status: "unavailable", reason: "Copilot CLI output exceeded the size limit" });
      }
    });

    child.stdin?.on("error", () => {
      /* handled by close / error */
    });

    try {
      child.stdin?.write(encodeJsonRpcFrame({ jsonrpc: "2.0", id: 1, method: "auth.getStatus", params: {} }));
      child.stdin?.write(encodeJsonRpcFrame({ jsonrpc: "2.0", id: 2, method: "models.list", params: {} }));
    } catch {
      finish({ status: "unavailable", reason: "failed to send JSON-RPC requests to GitHub Copilot CLI" });
    }
  });

const copilotFinding = (message: string, remediation: string): DoctorFinding => ({
  class: "toolchain",
  code: DOCTOR_CODES.toolchain,
  subject: "copilot",
  message,
  remediation
});

export type CopilotReadinessInput = {
  home?: string | null;
  env?: NodeJS.ProcessEnv;
  installRoot?: string;
  /** Saved workspace agents[].model (if present in valid or raw workspace config). */
  savedModel?: string | null;
  /** Path to workspace config, used for source reporting. */
  configPath: string;
  /** Command shown in retry instructions (defaults to `coord onboard`). */
  retryCommand?: string;
  /** When true (invalid saved config path), evaluate configured model + sign-in only. */
  signInOnly?: boolean;
  read?: CopilotAccessReader;
};

export type CopilotReadinessResult = {
  findings: DoctorFinding[];
  /** Verified coord default (`mai-code-2`) to save only when all checks pass and nothing was configured. */
  defaultModel?: string;
  /** Human-readable model + source line for onboarding output. */
  modelSummary: string;
};

export const checkCopilotReadiness = async (input: CopilotReadinessInput): Promise<CopilotReadinessResult> => {
  const env = input.env ?? process.env;
  const retry = input.retryCommand ?? "coord onboard";
  const findings: DoctorFinding[] = [];
  const hasCustomProvider = (env.COPILOT_PROVIDER_BASE_URL ?? "").trim() !== "";
  const hasToken = (env.COPILOT_GITHUB_TOKEN ?? "").trim() !== "";

  // ---- Decision 1: configured model ---------------------------------------
  let configured: ConfiguredCopilotModel | null = null;
  let modelUnreadable: string | null = null;
  let modelValid = true;

  if (typeof input.savedModel === "string" && input.savedModel.trim() !== "") {
    configured = { model: input.savedModel.trim(), source: input.configPath };
  } else {
    try {
      configured = copilotConfiguredModel(input.home, env);
    } catch (error) {
      modelUnreadable = error instanceof Error ? error.message : String(error);
      modelValid = false;
      findings.push(
        copilotFinding(
          modelUnreadable,
          `Fix the Copilot settings file or choose a concrete model via agents[].model in ${input.configPath} or COPILOT_MODEL, then rerun \`${retry}\`.`
        )
      );
    }
  }

  if (configured !== null) {
    if (configured.model.toLowerCase() === "auto" || !COPILOT_MODEL_PATTERN.test(configured.model)) {
      modelValid = false;
      findings.push(
        copilotFinding(
          `Configured Copilot model ${JSON.stringify(configured.model)} from ${configured.source} is not a concrete, valid model id.`,
          `Choose a concrete model id (not "auto") in ${configured.source} (or via agents[].model in ${input.configPath} or COPILOT_MODEL), then rerun \`${retry}\`.`
        )
      );
    }
  }

  const targetModel = modelValid ? (configured?.model ?? COPILOT_DEFAULT_MODEL) : null;

  const pushCustomProviderFinding = (): void => {
    findings.push(
      copilotFinding(
        "Copilot custom provider model access was not verified because COPILOT_PROVIDER_BASE_URL is set and Copilot's model check does not query custom providers.",
        `Unset COPILOT_PROVIDER_BASE_URL (and any other custom provider variables) and rerun \`${retry}\`.`
      )
    );
  };

  // ---- No-home guard before invoking reader -------------------------------
  if (input.home === null && !hasToken) {
    findings.push(
      copilotFinding(
        "Copilot sign-in and model access are unchecked because no owner home is configured and COPILOT_GITHUB_TOKEN is not set.",
        `Set a nonblank COPILOT_GITHUB_TOKEN (or run with an owner home where Copilot is signed in) and rerun \`${retry}\`.`
      )
    );
    if (!input.signInOnly && hasCustomProvider) pushCustomProviderFinding();
    return {
      findings,
      modelSummary: formatModelSummary({ configured, modelUnreadable, configPath: input.configPath })
    };
  }

  // ---- Query Copilot CLI (or injected reader) -----------------------------
  const reader = input.read ?? readCopilotAccess;
  const access = await reader({
    ...(input.home === undefined ? {} : { home: input.home }),
    env,
    ...(input.installRoot === undefined ? {} : { installRoot: input.installRoot })
  });

  if (access.status === "unavailable") {
    findings.push(
      copilotFinding(
        `Copilot sign-in and model access are unchecked: ${access.reason}.`,
        access.notFound
          ? `Install GitHub Copilot CLI (https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli), sign in with \`copilot login\`, then rerun \`${retry}\`.`
          : access.noHomeToken
            ? `Set a nonblank COPILOT_GITHUB_TOKEN (or run with an owner home where Copilot is signed in) and rerun \`${retry}\`.`
            : `Resolve the Copilot CLI problem above and rerun \`${retry}\`.`
      )
    );
    if (!input.signInOnly && hasCustomProvider) pushCustomProviderFinding();
    return {
      findings,
      modelSummary: formatModelSummary({ configured, modelUnreadable, configPath: input.configPath })
    };
  }

  // ---- Decision 2: sign-in ------------------------------------------------
  const signedIn = access.isAuthenticated && access.authType !== "gh-cli";
  if (!signedIn) {
    findings.push(
      copilotFinding(
        access.authType === "gh-cli"
          ? "GitHub Copilot CLI is not signed in with its own session (reported authType 'gh-cli', which coord does not rely on)."
          : hasToken
            ? "GitHub Copilot CLI did not sign in with the supplied COPILOT_GITHUB_TOKEN."
            : "GitHub Copilot CLI is not signed in.",
        hasToken
          ? `Replace COPILOT_GITHUB_TOKEN with a valid Copilot token (or unset it and run \`copilot login\`), then rerun \`${retry}\`.`
          : `Run \`copilot login\` (or set COPILOT_GITHUB_TOKEN), then rerun \`${retry}\`.`
      )
    );
  }

  // ---- Decision 3: model access -------------------------------------------
  if (!input.signInOnly) {
    if (hasCustomProvider) {
      pushCustomProviderFinding();
    } else if (!signedIn) {
      findings.push(
        copilotFinding(
          "Copilot model access is unchecked because GitHub Copilot CLI is not signed in.",
          `Sign in to GitHub Copilot CLI and rerun \`${retry}\` to verify model access.`
        )
      );
    } else if (access.modelsError !== null) {
      findings.push(
        copilotFinding(
          `Copilot model access is unchecked because models.list failed (${access.modelsError}).`,
          `Verify Copilot CLI access and rerun \`${retry}\`.`
        )
      );
    } else if (targetModel !== null) {
      const usableIds = access.models
        .filter((entry) => entry.policyState === undefined || entry.policyState === "enabled")
        .map((entry) => entry.id);
      const matched = access.models.find((entry) => entry.id === targetModel);
      if (matched === undefined) {
        const listNote = usableIds.length > 0
          ? ` Usable models: ${usableIds.join(", ")}.`
          : " No usable models were returned for this account.";
        findings.push(
          copilotFinding(
            `Copilot model '${targetModel}' is unavailable to the signed-in account.${listNote}`,
            `Choose an available model (via agents[].model in ${input.configPath}, COPILOT_MODEL, or $COPILOT_HOME/settings.json) and rerun \`${retry}\`.`
          )
        );
      } else if (matched.policyState !== undefined && matched.policyState !== "enabled") {
        const altNote = usableIds.length > 0 ? ` (or choose an enabled model such as ${usableIds.join(", ")})` : "";
        findings.push(
          copilotFinding(
            `Copilot model '${targetModel}' has policy state '${matched.policyState}' and must be enabled before onboarding can use it.`,
            `Enable '${targetModel}' in your GitHub Copilot settings${altNote}, then rerun \`${retry}\`.`
          )
        );
      }
    }
  }

  const defaultModel = !input.signInOnly && findings.length === 0 && configured === null && modelValid
    ? COPILOT_DEFAULT_MODEL
    : undefined;

  return {
    findings,
    ...(defaultModel === undefined ? {} : { defaultModel }),
    modelSummary: formatModelSummary({ configured, modelUnreadable, defaultModel, configPath: input.configPath })
  };
};

const formatModelSummary = (input: {
  configured: ConfiguredCopilotModel | null;
  modelUnreadable: string | null;
  defaultModel?: string;
  configPath: string;
}): string => {
  if (input.defaultModel !== undefined) {
    return `Copilot model: ${input.defaultModel} (coord default, saved in ${input.configPath})`;
  }
  if (input.configured !== null) {
    return `Copilot model: ${input.configured.model} (${input.configured.source})`;
  }
  if (input.modelUnreadable !== null) {
    return `Copilot model: unreadable (${input.modelUnreadable})`;
  }
  return `Copilot model: ${COPILOT_DEFAULT_MODEL} (coord default, not saved)`;
};
