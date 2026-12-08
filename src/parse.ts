import { existsSync, readFileSync } from "node:fs";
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
  return /not authenticated/i.test(stdout);
}

export function explainAuthFailure(stderr: string, authFileExists: boolean, authPath: string): string {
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
  if (!authFileExists) {
    return (
      `No ${authPath}. Mount -v "$HOME/.grok:/root/.grok" (container path /root/.grok). ` +
      "Do not pass an empty XAI_API_KEY; a blank value overrides the mounted login." +
      extra
    );
  }
  return (
    `容器里已经有 ${authPath}，但 grok 仍报未登录。不要在 TUI 对话框里输入 whoami，那只是 Linux 用户名。` +
    "在宿主机普通终端执行 `grok whoami --format json` 和 `grok --version`。若 isAuthenticated 为 false，说明 auth.json 里没有可用令牌，在同一终端执行 `grok login` 后再 `docker restart`。不要传空的 XAI_API_KEY。" +
    extra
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
        if (Array.isArray(value)) report.valueTypes[key] = `array:${value.length}`;
        else if (value && typeof value === "object") {
          report.valueTypes[key] = `object:${Object.keys(value as object).slice(0, 12).join(",")}`;
        } else if (typeof value === "string") report.valueTypes[key] = `string:${value.length}`;
        else report.valueTypes[key] = typeof value;
      }
    }
  } catch {
    report.topType = "unreadable";
  }
  return report;
}
