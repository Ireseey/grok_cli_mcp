import { randomUUID, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { buildHeadlessArgs } from "./argv.js";
import { isEffort, isModelId, type AppConfig, type Effort } from "./config.js";
import { executeGrok } from "./runner.js";

type ChatMessage = { role?: string; content?: unknown };
type Json = Record<string, unknown>;

export function adminKey(): string {
  return (process.env.BRIDGE_ADMIN_KEY ?? "").trim();
}

/** Pool bearer. When unset, /v1 keeps accepting the admin key so older containers still work. */
export function poolKey(): string {
  const api = (process.env.BRIDGE_API_KEY ?? "").trim();
  if (api) return api;
  return adminKey();
}

export function poolMode(): "api" | "admin" | "off" {
  if ((process.env.BRIDGE_API_KEY ?? "").trim()) return "api";
  if (adminKey()) return "admin";
  return "off";
}

export function bridgeConfigured(): boolean {
  return poolKey().length > 0;
}

export function uiConfigured(): boolean {
  return adminKey().length > 0;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function requireBridgeAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = poolKey();
  if (!expected) {
    res.status(503).json({
      error: {
        message: "Bridge is off. Set BRIDGE_API_KEY, or BRIDGE_ADMIN_KEY when the pool key is unset.",
        type: "server_error",
        code: "bridge_disabled",
      },
    });
    return;
  }
  const presented = bearer(req);
  if (!presented || !safeEqual(presented, expected)) {
    res.status(401).json({
      error: { message: "Invalid API key.", type: "invalid_request_error", code: "invalid_api_key" },
    });
    return;
  }
  next();
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = adminKey();
  if (!expected) {
    res.status(503).json({ ok: false, error: "BRIDGE_ADMIN_KEY is unset" });
    return;
  }
  const presented = bearer(req);
  if (!presented || !safeEqual(presented, expected)) {
    res.status(401).json({ ok: false, error: "invalid admin key" });
    return;
  }
  next();
}

function bearer(req: Request): string {
  const header = req.header("authorization") ?? "";
  return /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, "").trim() : "";
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const record = part as Json;
      if (typeof record.text === "string") return record.text;
      if (typeof record.content === "string") return record.content;
      return "";
    })
    .filter((part) => part.trim() !== "")
    .join("\n");
}

/** One headless prompt. OpenAI roles stay in the text so a stateless CLI still sees the thread. */
export function promptFromBody(body: Json): string {
  const input = body.input;
  if (typeof input === "string" && input.trim()) return input.trim();
  if (Array.isArray(input)) {
    const lines = input
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        const record = item as Json;
        const role = typeof record.role === "string" ? record.role : "user";
        const text = textOf(record.content ?? record.text);
        return text ? `${role}: ${text}` : "";
      })
      .filter(Boolean);
    if (lines.length) return lines.join("\n\n");
  }
  if (Array.isArray(body.messages)) {
    const lines = (body.messages as ChatMessage[])
      .map((message) => {
        const role = message.role || "user";
        const text = textOf(message.content);
        return text ? `${role}: ${text}` : "";
      })
      .filter(Boolean);
    if (lines.length) return lines.join("\n\n");
  }
  return "";
}

function requestedModel(body: Json, config: AppConfig): string {
  const raw = typeof body.model === "string" ? body.model.trim() : "";
  if (raw && isModelId(raw) && /^(grok|composer)/i.test(raw)) return raw;
  return config.defaultModel;
}

function requestedEffort(body: Json, fallback: Effort): Effort {
  const raw =
    (typeof body.reasoning_effort === "string" && body.reasoning_effort) ||
    (typeof body.effort === "string" && body.effort) ||
    "";
  const effort = raw.trim().toLowerCase();
  return isEffort(effort) ? effort : fallback;
}

function openAiError(res: Response, status: number, message: string, type: string, code: string): void {
  if (res.headersSent) return;
  res.status(status).json({ error: { message, type, code } });
}

export async function completeTurn(config: AppConfig, body: Json): Promise<{ text: string; model: string; effort: Effort }> {
  const prompt = promptFromBody(body);
  if (!prompt) throw Object.assign(new Error("messages or input is empty"), { status: 400, code: "invalid_prompt" });
  const model = requestedModel(body, config);
  const effort = requestedEffort(body, config.defaultEffort);
  const permissionMode = typeof body.permission_mode === "string" ? body.permission_mode : undefined;
  const built = buildHeadlessArgs({ prompt, model, effort, permissionMode }, config);
  const call = await executeGrok(config, built.args, {
    model: built.model,
    effort: built.effort,
    cwd: built.cwd,
    format: "json",
  });
  if (!call.ok) {
    throw Object.assign(new Error(call.text || "grok failed"), { status: 502, code: "cli_error" });
  }
  return { text: call.text, model: built.model, effort: built.effort };
}

function chatCompletion(id: string, created: number, model: string, text: string): Json {
  return {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: "stop",
      },
    ],
  };
}

function responseObject(id: string, model: string, text: string, status: "completed" | "in_progress"): Json {
  return {
    id,
    object: "response",
    status,
    model,
    output: [
      {
        type: "message",
        role: "assistant",
        status: status === "completed" ? "completed" : "in_progress",
        content: [{ type: "output_text", text }],
      },
    ],
  };
}

function writeSse(res: Response, event: string | undefined, data: unknown): void {
  if (event) res.write(`event: ${event}\n`);
  res.write(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
}

export function registerOpenAi(app: import("express").Express, config: AppConfig): void {
  const auth = requireBridgeAuth;

  // Every /v1/* path and method sits behind the pool key, so a probe without the
  // header is 401 even on a method or path the bridge does not implement.
  app.use("/v1", auth);

  const models = (_req: Request, res: Response): void => {
    res.json({
      object: "list",
      data: [
        {
          id: config.defaultModel,
          object: "model",
          created: 0,
          owned_by: "grok-cli-mcp",
        },
      ],
    });
  };
  app.get("/v1/models", auth, models);
  app.post("/v1/models", auth, models);

  app.post("/v1/chat/completions", auth, async (req, res) => {
    const body = (req.body ?? {}) as Json;
    let turn: { text: string; model: string };
    try {
      turn = await completeTurn(config, body);
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 500;
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "internal_error";
      openAiError(res, status, error instanceof Error ? error.message : String(error), "server_error", code);
      return;
    }
    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    if (body.stream === true) {
      res.status(200);
      res.setHeader("content-type", "text/event-stream");
      res.setHeader("cache-control", "no-cache");
      writeSse(res, undefined, {
        id,
        object: "chat.completion.chunk",
        created,
        model: turn.model,
        choices: [{ index: 0, delta: { role: "assistant", content: turn.text }, finish_reason: null }],
      });
      writeSse(res, undefined, {
        id,
        object: "chat.completion.chunk",
        created,
        model: turn.model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      });
      writeSse(res, undefined, "[DONE]");
      res.end();
      return;
    }
    res.json(chatCompletion(id, created, turn.model, turn.text));
  });

  app.post("/v1/responses", auth, async (req, res) => {
    const body = (req.body ?? {}) as Json;
    let turn: { text: string; model: string };
    try {
      turn = await completeTurn(config, body);
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 500;
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "internal_error";
      openAiError(res, status, error instanceof Error ? error.message : String(error), "server_error", code);
      return;
    }
    const id = `resp_${randomUUID().replace(/-/g, "")}`;
    const completed = responseObject(id, turn.model, turn.text, "completed");
    if (body.stream === true) {
      res.status(200);
      res.setHeader("content-type", "text/event-stream");
      res.setHeader("cache-control", "no-cache");
      writeSse(res, "response.created", {
        type: "response.created",
        response: responseObject(id, turn.model, "", "in_progress"),
      });
      writeSse(res, "response.output_text.delta", {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        delta: turn.text,
      });
      writeSse(res, "response.completed", { type: "response.completed", response: completed });
      res.end();
      return;
    }
    res.json(completed);
  });
}
