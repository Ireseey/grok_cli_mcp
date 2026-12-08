import { randomUUID } from "node:crypto";
import {
  type AppConfig,
  type Effort,
  type OutputFormat,
  type PermissionCeiling,
  isEffort,
  isModelId,
  normalizePermissionMode,
} from "./config.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Higher rank is more permissive. `default` and `auto-review` are the same rank. */
const PERMISSION_RANK: Record<PermissionCeiling, number> = {
  "read-only": 0,
  "auto-review": 1,
  default: 1,
  yolo: 2,
};

export interface QueryRequest {
  prompt: string;
  model?: string;
  effort?: Effort;
  sessionId?: string;
  continueSession?: boolean;
  newSession?: boolean;
  cwd?: string;
  outputFormat?: OutputFormat;
  kind?: "query" | "review";
  /** Per-call mode. Omit to use the configured ceiling. */
  permissionMode?: string;
  /** Pass `--no-plan` when true. */
  noPlan?: boolean;
}

export interface BuiltCommand {
  args: string[];
  model: string;
  effort: Effort;
  cwd?: string;
  permissionMode: PermissionCeiling;
}

export function resolveModel(requested: string | undefined, fallback: string): string {
  const value = (requested ?? "").trim();
  const chosen = value || fallback;
  if (!isModelId(chosen)) {
    throw new Error(
      `invalid model id ${JSON.stringify(chosen)}; expected a token such as grok-4.7`,
    );
  }
  return chosen;
}

export function assertSessionId(value: string): string {
  const id = value.trim();
  if (!id || id.length > 200) throw new Error("session_id is empty or too long");
  if (/[\0\r\n]/.test(id)) throw new Error("session_id contains invalid characters");
  if (id.startsWith("-")) throw new Error("session_id must not start with '-'");
  return id;
}

export function assertUuid(value: string): string {
  const id = value.trim();
  if (!UUID_RE.test(id)) {
    throw new Error(`new session id must be a UUID, got ${JSON.stringify(value)}`);
  }
  return id;
}

export function assertCwd(value: string): string {
  const cwd = value.trim();
  if (!cwd || cwd.length > 4096) throw new Error("cwd is empty or too long");
  if (/[\0\r\n]/.test(cwd)) throw new Error("cwd contains invalid characters");
  return cwd;
}

export function resolvePermissionMode(
  ceiling: PermissionCeiling,
  requested?: string,
): PermissionCeiling {
  const raw = requested?.trim() ?? "";
  if (!raw) return ceiling;
  if (raw.toLowerCase() === "plan") {
    throw new Error(
      "permission_mode plan is not a headless flag. The TUI status \"plan\" is a session mode, separate from permissions. Pass no_plan=true to send --no-plan, or omit permission_mode.",
    );
  }
  const mode = normalizePermissionMode(raw);
  if (!mode) {
    throw new Error(
      `invalid permission_mode ${JSON.stringify(requested)}; expected read-only, default, yolo, always-approve, or auto-review`,
    );
  }
  if (PERMISSION_RANK[mode] > PERMISSION_RANK[ceiling]) {
    throw new Error(
      `permission_mode ${mode} exceeds GROK_MCP_PERMISSION_CEILING=${ceiling}`,
    );
  }
  return mode;
}

export function permissionArgs(mode: PermissionCeiling, kind: "query" | "review"): string[] {
  if (kind === "review" || mode === "read-only") {
    const args = [
      "--sandbox",
      "read-only",
      "--permission-mode",
      "dontAsk",
      "--allow",
      "Read",
      "--allow",
      "Grep",
      "--allow",
      "Glob",
    ];
    if (kind === "review") {
      args.push(
        "--allow",
        "Bash(git diff*)",
        "--allow",
        "Bash(git status*)",
        "--allow",
        "Bash(git log*)",
      );
    }
    return args;
  }
  if (mode === "yolo") return ["--always-approve"];
  if (mode === "auto-review") return ["--permission-mode", "auto"];
  return [];
}

/**
 * Headless argv. Always includes `-m` (default grok-4.7) and `--effort`.
 * session_id resumes (`--resume`). new_session names a fresh UUID (`--session-id`).
 * continue is `--continue` and cannot be combined with a session id.
 */
export function buildHeadlessArgs(req: QueryRequest, config: AppConfig): BuiltCommand {
  const prompt = req.prompt ?? "";
  if (!prompt.trim()) throw new Error("prompt is empty");
  if (req.continueSession && (req.sessionId?.trim() || req.newSession)) {
    throw new Error("continue cannot be combined with session_id or new_session");
  }

  const model = resolveModel(req.model, config.defaultModel);
  const effort = req.effort ?? config.defaultEffort;
  if (!isEffort(effort)) throw new Error(`invalid effort: ${String(effort)}`);
  const permissionMode = resolvePermissionMode(config.permissionCeiling, req.permissionMode);

  const format = req.outputFormat ?? "json";
  const args = [
    "--no-auto-update",
    "--no-alt-screen",
    "--output-format",
    format,
    "-m",
    model,
    "--effort",
    effort,
    "-p",
    prompt,
  ];

  let cwd: string | undefined;
  if (req.cwd !== undefined && req.cwd.trim() !== "") {
    cwd = assertCwd(req.cwd);
    args.push("--cwd", cwd);
  }

  if (req.continueSession) {
    args.push("--continue");
  } else if (req.newSession) {
    const id = assertUuid(req.sessionId?.trim() || randomUUID());
    args.push("--session-id", id);
  } else if (req.sessionId !== undefined && req.sessionId.trim() !== "") {
    args.push("--resume", assertSessionId(req.sessionId));
  }

  if (req.noPlan) args.push("--no-plan");
  args.push(...permissionArgs(permissionMode, req.kind ?? "query"));
  return { args, model, effort, cwd, permissionMode };
}

export function buildModelsArgs(): string[] {
  return ["models"];
}

export function buildSessionsArgs(opts: {
  query?: string;
  limit?: number;
  all?: boolean;
}): string[] {
  const query = opts.query?.trim() ?? "";
  if (query.startsWith("-")) throw new Error("sessions query must not start with '-'");
  if (/[\0\r\n]/.test(query)) throw new Error("sessions query contains invalid characters");

  const args = ["sessions"];
  if (query) args.push("search", query);
  else args.push("list");

  if (opts.limit !== undefined) {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 500) {
      throw new Error("limit must be an integer between 1 and 500");
    }
    args.push("--limit", String(opts.limit));
  }
  if (opts.all) {
    if (query) throw new Error("--all is only valid for sessions list, not search");
    args.push("--all");
  }
  return args;
}

export function reviewPrompt(focus?: string): string {
  const lines = [
    "Review the current git repository for regressions, security issues, missing tests, and broken contracts.",
    "Inspect the working tree (git status, git diff, and the staged diff). Do not modify files.",
    "Respond in structured markdown with sections: Summary, Findings, Residual risks.",
    "Each finding needs severity (high|medium|low), file, why it matters, and a concrete fix.",
  ];
  const extra = focus?.trim();
  if (extra) lines.push("", "Additional focus:", extra);
  return lines.join("\n");
}
