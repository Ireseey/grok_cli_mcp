import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { OutputFormat } from "./config.js";

export interface ParsedGrokOutput {
  parsed: boolean;
  ok: boolean;
  text: string;
  sessionId?: string;
  stopReason?: string;
  json?: unknown;
}

export function parseGrokOutput(stdout: string, format: OutputFormat): ParsedGrokOutput {
  const trimmed = stdout.trim();
  if (!trimmed) return { parsed: false, ok: false, text: "" };
  if (format === "plain") return { parsed: true, ok: true, text: trimmed };

  if (format === "streaming-json") return parseStreaming(trimmed);

  const json = tryParseJsonBlob(trimmed);
  if (!json || typeof json !== "object") {
    return { parsed: false, ok: true, text: trimmed };
  }
  return fromObject(json, trimmed);
}

function parseStreaming(raw: string): ParsedGrokOutput {
  const events: unknown[] = [];
  let loose = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      loose = true;
    }
  }
  if (events.length === 0) return { parsed: false, ok: true, text: raw };

  const texts: string[] = [];
  let sessionId: string | undefined;
  let stopReason: string | undefined;
  let errorMessage: string | undefined;
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const record = event as Record<string, unknown>;
    sessionId = pickSession(record) ?? sessionId;
    if (typeof record.stopReason === "string") stopReason = record.stopReason;
    if (record.type === "error" && typeof record.message === "string") errorMessage = record.message;
    if (record.type === "text" && typeof record.data === "string") texts.push(record.data);
    if (record.type === "result") {
      const text = extractText(record);
      if (text) texts.push(text);
    }
  }

  if (errorMessage && texts.length === 0) {
    return { parsed: true, ok: false, text: errorMessage, sessionId, stopReason, json: events };
  }
  const text = texts.join("") || raw;
  return {
    parsed: !loose,
    ok: !errorMessage,
    text,
    sessionId,
    stopReason,
    json: events,
  };
}

function fromObject(json: unknown, fallbackText: string): ParsedGrokOutput {
  const record = json as Record<string, unknown>;
  if (record.type === "error") {
    const message = typeof record.message === "string" ? record.message : fallbackText;
    return {
      parsed: true,
      ok: false,
      text: message,
      sessionId: pickSession(record),
      json,
    };
  }
  return {
    parsed: true,
    ok: true,
    text: extractText(record) || JSON.stringify(json, null, 2),
    sessionId: pickSession(record),
    stopReason: typeof record.stopReason === "string" ? record.stopReason : undefined,
    json,
  };
}

function extractText(record: Record<string, unknown>): string {
  if (typeof record.text === "string") return record.text;
  if (typeof record.result === "string") return record.result;
  if (typeof record.data === "string") return record.data;
  return "";
}

function pickSession(record: Record<string, unknown>): string | undefined {
  if (typeof record.sessionId === "string" && record.sessionId.trim()) return record.sessionId;
  if (typeof record.session_id === "string" && record.session_id.trim()) return record.session_id;
  return undefined;
}

function tryParseJsonBlob(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    /* keep looking */
  }
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i] ?? "");
    } catch {
      /* next line */
    }
  }
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function looksUnauthenticated(stdout: string): boolean {
  return /not authenticated|not logged in/i.test(stdout);
}

const TOKEN_FIELD_NAMES = ["key", "refresh_token", "access_token", "accessToken", "refreshToken"] as const;

export interface WhoamiReport {
  parsed: boolean;
  rawKind: "json" | "text" | "empty";
  status?: string;
  isAuthenticated?: boolean;
  hasAccessToken?: boolean;
  hasRefreshToken?: boolean;
  message?: string;
}

export interface AuthHintContext {
  whoami?: WhoamiReport;
  version?: string;
  cursorAuth?: Array<{ path: string; exists: boolean }>;
  oidcSlot?: boolean;
  oidcHasKey?: boolean;
  oidcHasRefresh?: boolean;
}

/** `grok whoami --format json`. Drops everything except the login flags. */
export function parseWhoami(stdout: string): WhoamiReport {
  const trimmed = stdout.trim();
  if (!trimmed) return { parsed: false, rawKind: "empty" };
  const json = tryParseJsonBlob(trimmed);
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const record = json as Record<string, unknown>;
    return {
      parsed: true,
      rawKind: "json",
      status: typeof record.status === "string" ? record.status : undefined,
      isAuthenticated: typeof record.isAuthenticated === "boolean" ? record.isAuthenticated : undefined,
      hasAccessToken: typeof record.hasAccessToken === "boolean" ? record.hasAccessToken : undefined,
      hasRefreshToken: typeof record.hasRefreshToken === "boolean" ? record.hasRefreshToken : undefined,
      message: typeof record.message === "string" ? record.message.slice(0, 200) : undefined,
    };
  }
  const line = trimmed.split(/\r?\n/).find((item) => item.trim()) ?? "";
  return { parsed: false, rawKind: "text", message: line.slice(0, 200) };
}

export function cursorAuthPaths(env: NodeJS.ProcessEnv, grokHome: string): string[] {
  const xdg = (env.XDG_CONFIG_HOME ?? "").trim();
  const home = (env.HOME ?? "").trim() || "/root";
  const paths = [
    xdg ? path.join(xdg, "cursor", "auth.json") : "",
    grokHome ? path.join(grokHome, "xdg", "cursor", "auth.json") : "",
    path.join(home, ".config", "cursor", "auth.json"),
    path.join(home, ".cursor", "auth.json"),
  ].filter((item) => item !== "");
  return [...new Set(paths)];
}

/** Unified 2.x TUI stores its login under this key. The name is the harness format, not the desktop editor. */
export const CURSOR_SESSION_KEY = "cursor::session";

export type CursorAuthKind = "session" | "file" | "no";

/** Names and file presence only. Never reads token strings out to the caller. */
export function cursorAuthKind(env: NodeJS.ProcessEnv, grokHome: string): CursorAuthKind {
  if (grokHome) {
    const described = describeAuthFile(path.join(grokHome, "auth.json"));
    if (described.keys?.includes(CURSOR_SESSION_KEY)) return "session";
  }
  if (cursorAuthPaths(env, grokHome).some((file) => existsSync(file))) return "file";
  return "no";
}

/**
 * Docker's default seccomp profile blocks the clone flags bwrap needs.
 * The mount and the existing -e lines are not the cause.
 */
export const SANDBOX_UNAVAILABLE_NOTE =
  "bwrap 创建 namespace 失败（Creating new namespace failed: Operation not permitted）。" +
  "这是 Docker 默认不允许新建 user/mount namespace，不是登录失败，也不是 ~/.grok 没挂上。" +
  "不要改现有的 -v 和 -e。权限上限仍是调用方传入的那一档，没有放宽。" +
  "这次若已跳过 --sandbox，则只保留 --permission-mode dontAsk 以及 Read、Grep、Glob；OS 沙箱没有生效（sandboxEnforced=false）。" +
  "分析内存可以读 /proc/meminfo，不要为了绕过而改成 always-approve。" +
  "只有在必须使用 OS 沙箱时，才在原 docker run 上额外加 --cap-add SYS_ADMIN --security-opt apparmor=unconfined，并设 GROK_MCP_BWRAP_NAMESPACES=1。" +
  "去掉 GROK_MCP_PERMISSION_CEILING 不会让带 permission_mode=read-only 的调用不再请求沙箱。" +
  "重建容器后如果对话里说没有 grok 工具，是客户端断开了；日志里有 http ready 就重新连接 http://127.0.0.1:8080/mcp。";

export function explainLegacyAuth(authPath: string, oidcHasKey: boolean): string {
  if (oidcHasKey) {
    return (
      `${authPath} 里已有 https://auth.x.ai::。这是稳定版 grok-legacy 的登录，用量记在 grok.com 的 SuperGrok 周池，不是 cursor.com。` +
      "若仍提示未登录，删掉空的 XAI_API_KEY。不要改挂载，也不要改 /usr/local/bin/grok。"
    );
  }
  return (
    `${authPath} 没有 https://auth.x.ai::。不要在容器里死磕 login：宿主机 grok 1.0.106 能打出 device code 时，容器里的 Connect timeout 是容器进程自己的 TCP，不是没挂载，也不是 usage 失败。` +
    "停掉正在等授权的那次登录（它如果没设 GROK_HOME，写的是 ~/.grok，不是挂进容器的那份目录）。在宿主机用同一只 1.0.106，把 GROK_HOME 指到 -v 左边的目录：" +
    '`GROK_HOME="<挂到 /root/.grok 的宿主机目录>" NO_OPEN_BROWSER=1 grok --leader-socket /tmp/grok-host-login.sock login`。' +
    "不要用容器里的 /usr/local/bin/grok，也不要 grok update --channel unified。" +
    "1.0.106 的 `usage --json` 在没有后台服务时不读账号，固定打印 can't show your plan's usage here yet。这句不是未登录，也不是 cursor.com。确认只看 auth.json 里 https://auth.x.ai:: 的 key 非空，不要把值打出来。"
  );
}

export function explainLegacyUsage(stderr: string): string | undefined {
  if (!/can't show your plan's usage here yet/i.test(stderr)) return undefined;
  return (
    "grok 1.0.106 走 shell 路由时，`usage` 不读账号，直接退出。这句不是未登录，也不是 cursor.com。" +
    "SuperGrok 只看 auth.json 的 https://auth.x.ai:: 槽里 key 非空。不要打印这个值，也不要 grok update --channel unified。"
  );
}

export function parseModelIds(text: string): { ids: string[]; starred?: string } {
  const ids: string[] = [];
  let starred: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([*-])\s+([A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127})\b/);
    if (!match) continue;
    const id = match[2];
    if (!ids.includes(id)) ids.push(id);
    if (match[1] === "*" && !starred) starred = id;
  }
  return { ids, starred };
}

export function explainBwrapFailure(stderr: string): string | undefined {
  if (!/Creating new namespace failed|No permissions to creating new namespace|bwrap exec failed/i.test(stderr)) {
    return undefined;
  }
  return SANDBOX_UNAVAILABLE_NOTE;
}

/**
 * The CLI still runs. It drops `--effort` when the account catalog lists no
 * selectable levels for that model (Grok Build Plus / legacy Start fix 4.7 at medium).
 */
export function explainEffortIgnored(stderr: string): string | undefined {
  if (!/has no effort levels/i.test(stderr)) return undefined;
  return (
    "MCP 已经把 --effort 传给 CLI。CLI 查的是这次登录的模型目录，目录里该模型没有可选 effort，于是打印 has no effort levels 并忽略 --effort / --reasoning-effort，请求仍会完成。" +
    "这只容器是终端 Grok CLI。选 Sign in with Grok 也只是认证，用量仍记在 cursor.com 的 included usage，不记在 grok.com 的 SuperGrok。" +
    "cursor.com 免费档没有可选档，Plus 和旧的 Start 则把 Grok 4.7 固定在 medium。这和 SuperGrok 的周池不是同一笔账，登录菜单改不了。" +
    "要合成一个池，只能到 cursor.com/unify 或 accounts.x.ai/unify 看完方案并结账。不要改挂载，也不要为了换额度再选一次 Sign in with Grok。" +
    "none 不能关掉 4.7 的推理。max 不在 4.7 的目录里。2026-12 没有比 grok-4.7 更新的官方旗舰 id。"
  );
}

export function explainAuthFailure(
  stderr: string,
  authFileExists: boolean,
  authPath: string,
  ctx: AuthHintContext = {},
): string {
  const detail = stderr
    .split("\n")
    .map((line) => line.trim())
    .find((line) =>
      /can't read the login store|expected struct|GrokAuth|StoredLogin|no login to fetch|not authenticated|Not logged in/i.test(
        line,
      ),
    );
  const extra = detail ? ` CLI said: ${detail.slice(0, 360)}` : "";
  if (/can't read the login store|expected struct StoredLogin|expected struct GrokAuth/i.test(stderr)) {
    return (
      `Found ${authPath}, but this Grok Build cannot parse it. That file is usually still the legacy CLI format. ` +
      "On the host, run `grok login` (unified CLI, https://x.ai/cli/unified/install.sh) so it rewrites ~/.grok/auth.json, then restart the container. The docker run line can stay the same." +
      extra
    );
  }
  if (authFileExists && unifiedWhoamiMiss(ctx)) {
    return unifiedLoginHint(authPath, ctx) + extra;
  }
  if (!authFileExists) {
    return (
      `No ${authPath}. Mount -v "$HOME/.grok:/root/.grok" (container path /root/.grok). ` +
      "Do not pass an empty XAI_API_KEY; a blank value overrides the mounted login." +
      extra
    );
  }
  return unifiedLoginHint(authPath, ctx) + extra;
}

function unifiedWhoamiMiss(ctx: AuthHintContext): boolean {
  const whoami = ctx.whoami;
  if (!whoami?.parsed) return false;
  if (whoami.hasAccessToken === false || whoami.hasRefreshToken === false) return true;
  if (whoami.isAuthenticated === false) return true;
  return /not logged in|not authenticated/i.test(whoami.message ?? "");
}

function unifiedLoginHint(authPath: string, ctx: AuthHintContext): string {
  const whoami = ctx.whoami;
  const measured = whoami?.parsed
    ? `容器 whoami：status=${whoami.status ?? "?"} isAuthenticated=${String(whoami.isAuthenticated)} hasAccessToken=${String(whoami.hasAccessToken)} hasRefreshToken=${String(whoami.hasRefreshToken)}。`
    : "";
  const version = ctx.version ? `容器版本：${ctx.version}。` : "";
  const oidc = ctx.oidcSlot
    ? ctx.oidcHasKey
      ? "auth.json 的 https://auth.x.ai:: 槽里 key 非空，那是公开版 CLI 的 access token，不是统一版 whoami 要的 accessToken。"
      : "auth.json 有 https://auth.x.ai:: 槽，但 key 为空。"
    : `已经有 ${authPath}。`;
  const refresh = ctx.oidcHasRefresh ? " refresh_token 也在，统一版仍然不拿它当 hasRefreshToken。" : "";
  return (
    `${measured}${version}${oidc}${refresh} ` +
    "统一版（grok 2.x [unified]）是终端 Grok CLI，不是桌面编辑器。whoami 只看 accessToken/refreshToken。" +
    "宿主机普通终端如果是 grok 1.0.106 且没有 [unified]，`grok whoami --format json` 会报 unexpected argument '--format'，Usage 是 `grok --reasoning-effort <EFFORT> <PROMPT>...`。那次 `grok login` 写进 ~/.grok 的会话，容器里的这只二进制不认。不要在 TUI 对话框里输入 whoami。" +
    "挂载没丢。不要加 XAI_API_KEY，也不要改现有的 docker run。" +
    "用容器里的统一版重新登录（镜像已设 NO_OPEN_BROWSER=1；没有 --device-auth 就去掉它，终端会打印链接）：" +
    "`docker exec -it GrokMCP /usr/local/bin/grok --no-leader login --device-auth`。" +
    "然后再 `docker exec GrokMCP /usr/local/bin/grok --no-leader whoami --format json`，isAuthenticated 为 true 才算。" +
    "统一版把会话写进已挂载的 auth.json 顶层键 cursor::session（字段名仍是 key / refresh_token，不要打印值）。" +
    "可以没有 $XDG_CONFIG_HOME/cursor/auth.json。启动日志 cursorAuth=no 只说明旧探测没看到那份 xdg 文件，不代表 whoami 未登录。"
  );
}

/** Shape only. Never returns token strings. */
export function describeAuthFile(authPath: string): {
  path: string;
  exists: boolean;
  bytes?: number;
  topType?: string;
  keys?: string[];
  valueTypes?: Record<string, string>;
  /** Non-empty token field names per object entry. Values are never copied. */
  tokenFields?: Record<string, string[]>;
} {
  if (!existsSync(authPath)) return { path: authPath, exists: false };
  const raw = readFileSync(authPath);
  const report: {
    path: string;
    exists: boolean;
    bytes: number;
    topType?: string;
    keys?: string[];
    valueTypes?: Record<string, string>;
    tokenFields?: Record<string, string[]>;
  } = { path: authPath, exists: true, bytes: raw.length };
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as unknown;
    report.topType = Array.isArray(parsed) ? "array" : parsed === null ? "null" : typeof parsed;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      report.keys = Object.keys(obj).slice(0, 40);
      report.valueTypes = {};
      for (const key of report.keys) {
        const value = obj[key];
        report.valueTypes[key] = typeLabel(value);
        const names = nonEmptyTokenFields(value);
        if (names.length > 0) {
          report.tokenFields ??= {};
          report.tokenFields[key] = names;
        }
      }
    }
  } catch {
    report.topType = "unreadable";
  }
  return report;
}

export function oidcSlotFlags(report: {
  keys?: string[];
  tokenFields?: Record<string, string[]>;
}): { oidcSlot: boolean; oidcHasKey: boolean; oidcHasRefresh: boolean } {
  const oidcSlot = (report.keys ?? []).some(
    (key) => key.startsWith("https://auth.x.ai::") || key === "https://accounts.x.ai/sign-in",
  );
  let oidcHasKey = false;
  let oidcHasRefresh = false;
  for (const [key, names] of Object.entries(report.tokenFields ?? {})) {
    if (!key.startsWith("https://auth.x.ai::") && key !== "https://accounts.x.ai/sign-in") continue;
    if (names.includes("key") || names.includes("access_token") || names.includes("accessToken")) oidcHasKey = true;
    if (names.includes("refresh_token") || names.includes("refreshToken")) oidcHasRefresh = true;
  }
  return { oidcSlot, oidcHasKey, oidcHasRefresh };
}

function typeLabel(value: unknown): string {
  if (Array.isArray(value)) return `array:${value.length}`;
  if (value && typeof value === "object") {
    return `object:${Object.keys(value as object).slice(0, 12).join(",")}`;
  }
  if (typeof value === "string") return `string:${value.length}`;
  if (value === null) return "null";
  return typeof value;
}

function nonEmptyTokenFields(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  return TOKEN_FIELD_NAMES.filter((name) => {
    const field = record[name];
    return typeof field === "string" && field.trim() !== "";
  });
}
