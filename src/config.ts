export const HARD_DEFAULT_MODEL = "grok-4.7";
export const HARD_DEFAULT_EFFORT = "high" as const;

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const CEILINGS = ["read-only", "default", "yolo"] as const;
export type PermissionCeiling = (typeof CEILINGS)[number];

export type TransportMode = "stdio" | "http";
export type OutputFormat = "json" | "streaming-json" | "plain";

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/;

export interface AppConfig {
  defaultModel: string;
  defaultEffort: Effort;
  permissionCeiling: PermissionCeiling;
  grokBinary: string;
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
  return (CEILINGS as readonly string[]).includes(value);
}

export function isModelId(value: string): boolean {
  return MODEL_RE.test(value);
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) return fallback;
  return value;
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

  const ceilingRaw = (env.GROK_MCP_PERMISSION_CEILING ?? "").trim().toLowerCase();
  let permissionCeiling: PermissionCeiling = "default";
  if (ceilingRaw) {
    if (isCeiling(ceilingRaw)) permissionCeiling = ceilingRaw;
    else {
      warnings.push(
        `GROK_MCP_PERMISSION_CEILING=${JSON.stringify(ceilingRaw)} is not one of ${CEILINGS.join(", ")}; using default`,
      );
    }
  }

  const binary = (env.GROK_BINARY ?? "").trim() || "grok";
  const transport: TransportMode =
    (env.GROK_MCP_TRANSPORT ?? "").trim().toLowerCase() === "http" ? "http" : "stdio";

  return {
    defaultModel,
    defaultEffort,
    permissionCeiling,
    grokBinary: binary,
    transport,
    host: (env.GROK_MCP_HOST ?? "").trim() || "0.0.0.0",
    port: positiveInt(env.GROK_MCP_PORT ?? env.PORT, 8080),
    timeoutMs: positiveInt(env.GROK_MCP_TIMEOUT_MS, 600_000),
    maxStdoutBytes: positiveInt(env.GROK_MCP_MAX_STDOUT_BYTES, 16 * 1024 * 1024),
    defaultCwd: (env.GROK_MCP_CWD ?? "").trim() || process.cwd(),
    warnings,
  };
}
