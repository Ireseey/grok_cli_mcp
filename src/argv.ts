import { randomUUID } from "node:crypto";
import {
  type AppConfig,
  type Effort,
  type OutputFormat,
  type PermissionMode,
  type SandboxProfile,
  isEffort,
  isModelId,
  normalizePermissionMode,
  normalizeSandbox,
} from "./config.js";
import { SANDBOX_UNAVAILABLE_NOTE } from "./parse.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Higher rank is more permissive. */
const PERMISSION_RANK: Record<PermissionMode, number> = {
  "read-only": 0,
  plan: 1,
  dontAsk: 2,
  acceptEdits: 3,
  auto: 3,
  default: 4,
  bypassPermissions: 5,
  "always-approve": 6,
};

const SANDBOX_LOOSENESS: Record<SandboxProfile, number> = {
  strict: 0,
  "read-only": 1,
  workspace: 2,
  enabled: 3,
  disabled: 3,
};

const PERMISSION_HINT =
  "permission_mode: default | acceptEdits | auto | dontAsk | bypassPermissions | plan | always-approve (--always-approve) | read-only (--sandbox read-only --permission-mode dontAsk). " +
  "sandbox: strict | read-only | workspace | enabled | disabled. " +
  "Aliases still accepted: yolo, auto-review, accept-edits, dont-ask, bypass.";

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
  /** `--sandbox`. Omitted unless set or the mode is read-only. */
  sandbox?: string;
  /** `--always-approve`. Also implied by permission_mode always-approve / yolo. */
  alwaysApprove?: boolean;
  /** Pass `--no-plan` when true. */
  noPlan?: boolean;
}

export interface BuiltCommand {
  args: string[];
  model: string;
  effort: Effort;
  cwd?: string;
  permissionMode: PermissionMode;
  sandbox?: SandboxProfile;
  /** False when --sandbox was skipped because bwrap cannot create a namespace. */
  sandboxEnforced: boolean;
  sandboxNote?: string;
  alwaysApprove: boolean;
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
  ceiling: PermissionMode,
  requested?: string,
): PermissionMode {
  const raw = requested?.trim() ?? "";
  if (!raw) return ceiling;
  const mode = normalizePermissionMode(raw);
  if (!mode) {
    throw new Error(`invalid permission_mode ${JSON.stringify(requested)}. ${PERMISSION_HINT}`);
  }
  if (PERMISSION_RANK[mode] > PERMISSION_RANK[ceiling]) {
    throw new Error(
      `permission_mode ${mode} exceeds GROK_MCP_PERMISSION_CEILING=${ceiling}. ${PERMISSION_HINT}`,
    );
  }
  return mode;
}

function resolveSandbox(ceiling: PermissionMode, mode: PermissionMode, requested?: string): SandboxProfile | undefined {
  const raw = requested?.trim() ?? "";
  const sandbox = raw ? normalizeSandbox(raw) : undefined;
  if (raw && !sandbox) {
    throw new Error(`invalid sandbox ${JSON.stringify(requested)}. ${PERMISSION_HINT}`);
  }
  if (mode === "read-only") {
    if (sandbox && SANDBOX_LOOSENESS[sandbox] > SANDBOX_LOOSENESS["read-only"]) {
      throw new Error(
        `sandbox ${sandbox} exceeds read-only. ${PERMISSION_HINT}`,
      );
    }
    return "read-only";
  }
  if (!sandbox) return undefined;
  const cap: SandboxProfile = PERMISSION_RANK[ceiling] >= PERMISSION_RANK.default ? "disabled" : "read-only";
  if (SANDBOX_LOOSENESS[sandbox] > SANDBOX_LOOSENESS[cap]) {
    throw new Error(
      `sandbox ${sandbox} exceeds GROK_MCP_PERMISSION_CEILING=${ceiling} (max sandbox ${cap}). ${PERMISSION_HINT}`,
    );
  }
  return sandbox;
}

export function bwrapNamespacesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.GROK_MCP_BWRAP_NAMESPACES ?? "").trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "no";
}

export function bwrapRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.GROK_MCP_REQUIRE_BWRAP ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function permissionArgs(
  mode: PermissionMode,
  kind: "query" | "review",
  sandbox?: SandboxProfile,
  alwaysApprove = false,
  namespaces = true,
): string[] {
  if (kind === "review" || mode === "read-only") {
    const args: string[] = [];
    if (namespaces) args.push("--sandbox", "read-only");
    args.push(
      "--permission-mode",
      "dontAsk",
      "--allow",
      "Read",
      "--allow",
      "Grep",
      "--allow",
      "Glob",
    );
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

  const args: string[] = [];
  if (sandbox && namespaces) args.push("--sandbox", sandbox);
  if (alwaysApprove || mode === "always-approve") args.push("--always-approve");
  if (
    mode === "acceptEdits" ||
    mode === "auto" ||
    mode === "dontAsk" ||
    mode === "bypassPermissions" ||
    mode === "plan"
  ) {
    args.push("--permission-mode", mode);
  }
  return args;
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
  const wantsApprove = req.alwaysApprove === true || permissionMode === "always-approve";
  if (wantsApprove && PERMISSION_RANK["always-approve"] > PERMISSION_RANK[config.permissionCeiling]) {
    throw new Error(
      `always_approve exceeds GROK_MCP_PERMISSION_CEILING=${config.permissionCeiling}. ${PERMISSION_HINT}`,
    );
  }
  const sandbox = resolveSandbox(config.permissionCeiling, permissionMode, req.sandbox);
  if (req.noPlan && permissionMode === "plan" && (req.kind ?? "query") !== "review") {
    throw new Error("no_plan cannot be combined with permission_mode plan (--no-plan vs --permission-mode plan)");
  }

  const kind = req.kind ?? "query";
  const namespaces = bwrapNamespacesEnabled();
  const wantsOsSandbox = kind === "review" || permissionMode === "read-only" || sandbox !== undefined;
  if (wantsOsSandbox && !namespaces && bwrapRequired()) {
    throw new Error(`GROK_MCP_REQUIRE_BWRAP=1，但容器建不了 namespace。${SANDBOX_UNAVAILABLE_NOTE}`);
  }
  const sandboxEnforced = wantsOsSandbox && namespaces;
  const sandboxNote = wantsOsSandbox && !namespaces ? SANDBOX_UNAVAILABLE_NOTE : undefined;

  const format = req.outputFormat ?? "json";
  const args = [
    "--no-leader",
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

  const alwaysApprove = wantsApprove && (req.kind ?? "query") !== "review" && permissionMode !== "read-only";
  if (req.noPlan) args.push("--no-plan");
  args.push(...permissionArgs(permissionMode, kind, sandbox, alwaysApprove, namespaces));
  return {
    args,
    model,
    effort,
    cwd,
    permissionMode,
    sandbox: sandboxEnforced ? sandbox ?? (kind === "review" || permissionMode === "read-only" ? "read-only" : undefined) : undefined,
    sandboxEnforced,
    sandboxNote,
    alwaysApprove,
  };
}

export function buildModelsArgs(): string[] {
  return ["--no-leader", "models"];
}

export function buildUsageArgs(): string[] {
  return ["--no-leader", "usage", "--json"];
}

export function buildSessionsArgs(opts: {
  query?: string;
  limit?: number;
  all?: boolean;
}): string[] {
  const query = opts.query?.trim() ?? "";
  if (query.startsWith("-")) throw new Error("sessions query must not start with '-'");
  if (/[\0\r\n]/.test(query)) throw new Error("sessions query contains invalid characters");

  const args = ["--no-leader", "sessions"];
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
