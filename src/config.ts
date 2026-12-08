export const HARD_DEFAULT_MODEL = "grok-4.7";
/** grok-legacy 1.0.106 rejects grok-4.7 with unknown model id. Starred id is grok-4.6. */
export const LEGACY_DEFAULT_MODEL = "grok-4.6";
export const HARD_DEFAULT_EFFORT = "high" as const;
/** Image path of the unified binary. Dockerfile ENV sets GROK_BINARY to this. */
export const UNIFIED_BINARY = "/usr/local/bin/grok";
/** Stable CLI from https://x.ai/cli/install.sh. Bills the grok.com SuperGrok pool. */
export const LEGACY_BINARY = "/usr/local/bin/grok-legacy";

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/**
 * Names match `grok --permission-mode` plus the two flags that are not modes:
 * `always-approve` (`--always-approve`) and `read-only` (`--sandbox read-only` with `dontAsk`).
 * Aliases accepted on input: yolo, auto-review, accept-edits, dont-ask, bypass.
 */
export const PERMISSION_MODES = [
  "read-only",
  "dontAsk",
  "plan",
  "acceptEdits",
  "auto",
  "default",
  "bypassPermissions",
  "always-approve",
] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** `grok --sandbox` profiles, plus enabled/disabled from the CLI help. */
export const SANDBOXES = ["strict", "read-only", "workspace", "enabled", "disabled"] as const;
export type SandboxProfile = (typeof SANDBOXES)[number];

export type PermissionCeiling = PermissionMode;

export type TransportMode = "stdio" | "http";
export type CliChannel = "unified" | "legacy";
export type OutputFormat =
  | "json"
  | "streaming-json"
  | "streaming-messages-json"
  | "stream-json"
  | "plain";

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/;

export interface AppConfig {
  defaultModel: string;
  defaultEffort: Effort;
  permissionCeiling: PermissionCeiling;
  grokBinary: string;
  /** unified: Cursor meter. legacy: SuperGrok weekly pool via grok-legacy. */
  cliChannel: CliChannel;
  transport: TransportMode;
  host: string;
  port: number;
  timeoutMs: number;
  maxStdoutBytes: number;
  defaultCwd: string;
  warnings: string[];
}

export function isEffort(value: string): value is Effort {
  return (EFFORTS as readonly string[]).includes(value);
}

export function isCeiling(value: string): value is PermissionCeiling {
  return (PERMISSION_MODES as readonly string[]).includes(value);
}

export function isSandbox(value: string): value is SandboxProfile {
  return (SANDBOXES as readonly string[]).includes(value);
}

/** Map aliases onto the CLI's own names. */
export function normalizePermissionMode(value: string): PermissionMode | undefined {
  const compact = value.trim().replace(/[\s_-]+/g, "").toLowerCase();
  if (!compact) return undefined;
  if (compact === "readonly") return "read-only";
  if (compact === "default") return "default";
  if (compact === "acceptedits") return "acceptEdits";
  if (compact === "auto" || compact === "autoreview") return "auto";
  if (compact === "dontask") return "dontAsk";
  if (compact === "bypass" || compact === "bypasspermissions") return "bypassPermissions";
  if (compact === "plan") return "plan";
  if (compact === "yolo" || compact === "alwaysapprove") return "always-approve";
  return undefined;
}

export function normalizeSandbox(value: string): SandboxProfile | undefined {
  const compact = value.trim().replace(/[\s_]+/g, "-").toLowerCase();
  if (compact === "off" || compact === "disabled") return "disabled";
  if (compact === "on" || compact === "enabled") return "enabled";
  if (compact === "workspace" || compact === "workspace-write") return "workspace";
  if (compact === "read-only" || compact === "readonly") return "read-only";
  if (compact === "strict") return "strict";
  return undefined;
}

export function isModelId(value: string): boolean {
  return MODEL_RE.test(value);
}

/** Unified keeps grok-4.7. Legacy 1.0.106 has no such id, so that one name becomes grok-4.6. */
export function modelForCli(channel: CliChannel, model: string): string {
  if (channel === "legacy" && model === HARD_DEFAULT_MODEL) return LEGACY_DEFAULT_MODEL;
  return model;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) return fallback;
  return value;
}

/**
 * Default stays the unified binary. `GROK_MCP_CLI=legacy` selects grok-legacy
 * unless GROK_BINARY points somewhere other than the image's unified path
 * (tests and custom installs).
 */
export function resolveGrokBinary(
  env: NodeJS.ProcessEnv,
  warnings: string[],
): { binary: string; channel: CliChannel } {
  const raw = (env.GROK_MCP_CLI ?? "").trim().toLowerCase();
  let channel: CliChannel = "unified";
  if (raw === "legacy" || raw === "supergrok" || raw === "stable") channel = "legacy";
  else if (raw && raw !== "unified") {
    warnings.push(
      `GROK_MCP_CLI=${JSON.stringify(raw)} is not unified or legacy; using unified`,
    );
  }

  const explicit = (env.GROK_BINARY ?? "").trim();
  const legacyPath = (env.GROK_LEGACY_BINARY ?? "").trim() || LEGACY_BINARY;
  const customBinary = explicit !== "" && explicit !== "grok" && explicit !== UNIFIED_BINARY;

  if (channel === "legacy" && !customBinary) {
    return { binary: legacyPath, channel };
  }
  return { binary: explicit || "grok", channel };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const warnings: string[] = [];

  const modelRaw = (env.GROK_MCP_DEFAULT_MODEL ?? "").trim();
  let defaultModel = HARD_DEFAULT_MODEL;
  if (modelRaw) {
    if (isModelId(modelRaw)) defaultModel = modelRaw;
    else {
      warnings.push(
        `GROK_MCP_DEFAULT_MODEL=${JSON.stringify(modelRaw)} is not a valid model id; using ${HARD_DEFAULT_MODEL}`,
      );
    }
  }

  const effortRaw = (env.GROK_MCP_DEFAULT_EFFORT ?? "").trim().toLowerCase();
  let defaultEffort: Effort = HARD_DEFAULT_EFFORT;
  if (effortRaw) {
    if (isEffort(effortRaw)) defaultEffort = effortRaw;
    else {
      warnings.push(
        `GROK_MCP_DEFAULT_EFFORT=${JSON.stringify(effortRaw)} is not one of ${EFFORTS.join(", ")}; using ${HARD_DEFAULT_EFFORT}`,
      );
    }
  }

  const ceilingRaw = (env.GROK_MCP_PERMISSION_CEILING ?? "").trim();
  let permissionCeiling: PermissionCeiling = "default";
  if (ceilingRaw) {
    const normalized = normalizePermissionMode(ceilingRaw);
    if (normalized) permissionCeiling = normalized;
    else {
      warnings.push(
        `GROK_MCP_PERMISSION_CEILING=${JSON.stringify(ceilingRaw)} is not one of ${PERMISSION_MODES.join(", ")}; using default`,
      );
    }
  }

  const binary = resolveGrokBinary(env, warnings);
  const mappedModel = modelForCli(binary.channel, defaultModel);
  if (mappedModel !== defaultModel) {
    warnings.push(
      `grok-legacy 1.0.106 rejects ${defaultModel}: unknown model id. Using ${mappedModel}. grok models lists grok-4.6 and grok-4.5. Leave GROK_MCP_DEFAULT_MODEL=grok-4.7; this process rewrites it. Unified /usr/local/bin/grok is unchanged.`,
    );
    defaultModel = mappedModel;
  }

  const transport: TransportMode =
    (env.GROK_MCP_TRANSPORT ?? "").trim().toLowerCase() === "http" ? "http" : "stdio";

  return {
    defaultModel,
    defaultEffort,
    permissionCeiling,
    grokBinary: binary.binary,
    cliChannel: binary.channel,
    transport,
    host: (env.GROK_MCP_HOST ?? "").trim() || "0.0.0.0",
    port: positiveInt(env.GROK_MCP_PORT ?? env.PORT, 8080),
    timeoutMs: positiveInt(env.GROK_MCP_TIMEOUT_MS, 600_000),
    maxStdoutBytes: positiveInt(env.GROK_MCP_MAX_STDOUT_BYTES, 16 * 1024 * 1024),
    defaultCwd: (env.GROK_MCP_CWD ?? "").trim() || process.cwd(),
    warnings,
  };
}
