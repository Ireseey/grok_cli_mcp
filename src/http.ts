import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express, { type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { AppConfig } from "./config.js";
import { cursorAuthKind } from "./parse.js";
import { sanitizeChildEnv } from "./runner.js";
import { createGrokMcpServer } from "./server.js";
import { bridgeConfigured, poolMode, registerOpenAi, requireBridgeAuth, uiConfigured } from "./openai.js";
import { registerUi } from "./ui.js";

function sessionIdOf(req: Request): string | undefined {
  const value = req.header("mcp-session-id")?.trim();
  return value ? value : undefined;
}

function rpcError(res: Response, status: number, code: number, message: string): void {
  if (res.headersSent) return;
  res.status(status).json({
    jsonrpc: "2.0",
    error: { code, message },
    id: null,
  });
}

export async function startHttp(config: AppConfig): Promise<Server> {
  const jsonResponse = process.env.GROK_MCP_HTTP_JSON === "1";
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const app = express();
  app.use(express.json({ limit: "4mb" }));

  app.get("/healthz", (_req, res) => {
    const child = sanitizeChildEnv(process.env);
    const grokHome = (child.GROK_HOME ?? "").trim();
    const xdg = (child.XDG_CONFIG_HOME ?? "").trim();
    const home = (child.HOME ?? "").trim() || "/root";
    const cursor = cursorAuthKind({ ...child, HOME: home, XDG_CONFIG_HOME: xdg }, grokHome);
    const namespaces = (child.GROK_MCP_BWRAP_NAMESPACES ?? process.env.GROK_MCP_BWRAP_NAMESPACES ?? "").trim();
    res.status(200).json({
      ok: true,
      transport: "streamable-http",
      sse: !jsonResponse,
      model: config.defaultModel,
      effort: config.defaultEffort,
      cli: config.cliChannel,
      binary: config.grokBinary,
      ceiling: config.permissionCeiling,
      timeoutMs: config.timeoutMs,
      grokHome: grokHome || null,
      authJson: grokHome ? existsSync(`${grokHome}/auth.json`) : false,
      xdgConfigHome: xdg || null,
      cursorAuth: cursor !== "no",
      cursorAuthKind: cursor,
      bwrapNamespaces: namespaces !== "0" && namespaces !== "false" && namespaces !== "no",
      apiKey: Boolean(child.XAI_API_KEY?.trim()),
      bridge: bridgeConfigured(),
      ui: uiConfigured(),
      pool: poolMode(),
    });
  });

  registerOpenAi(app, config);
  registerUi(app, config);

  async function openSession(req: Request, res: Response): Promise<void> {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: jsonResponse,
      onsessioninitialized: (sessionId) => {
        sessions.set(sessionId, transport);
      },
    });
    transport.onclose = () => {
      const sid = transport.sessionId;
      if (sid && sessions.get(sid) === transport) sessions.delete(sid);
    };
    const mcp = createGrokMcpServer(config);
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) await transport.close().catch(() => undefined);
      throw error;
    }
  }

  async function postMcp(req: Request, res: Response): Promise<void> {
    const sessionId = sessionIdOf(req);
    const existing = sessionId ? sessions.get(sessionId) : undefined;
    try {
      if (existing) {
        await existing.handleRequest(req, res, req.body);
        return;
      }
      if (!sessionId && isInitializeRequest(req.body)) {
        await openSession(req, res);
        return;
      }
      if (sessionId) {
        rpcError(res, 404, -32001, "Session not found");
        return;
      }
      rpcError(res, 400, -32000, "Bad Request: No valid session ID provided");
    } catch (error) {
      rpcError(res, 500, -32603, error instanceof Error ? error.message : String(error));
    }
  }

  async function withSession(req: Request, res: Response): Promise<void> {
    const sessionId = sessionIdOf(req);
    if (!sessionId) {
      rpcError(res, 400, -32000, "Bad Request: Mcp-Session-Id header is required");
      return;
    }
    const transport = sessions.get(sessionId);
    if (!transport) {
      rpcError(res, 404, -32001, "Session not found");
      return;
    }
    try {
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      rpcError(res, 500, -32603, error instanceof Error ? error.message : String(error));
    }
  }

  app.post("/mcp", requireBridgeAuth, (req, res) => {
    void postMcp(req, res);
  });
  app.get("/mcp", requireBridgeAuth, (req, res) => {
    void withSession(req, res);
  });
  app.delete("/mcp", requireBridgeAuth, (req, res) => {
    void withSession(req, res);
  });

  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolve());
  });

  const address = server.address();
  const shown =
    address && typeof address === "object" ? `${config.host}:${address.port}` : `${config.host}:${config.port}`;
  console.error(
    `grok-cli-mcp http ready http://${shown}/mcp health=http://${shown}/healthz ui=http://${shown}/ui model=${config.defaultModel} effort=${config.defaultEffort} sse=${!jsonResponse} bridge=${bridgeConfigured() ? "on" : "off"} pool=${poolMode()}`,
  );
  return server;
}
