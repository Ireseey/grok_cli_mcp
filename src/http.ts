import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AppConfig } from "./config.js";
import { cursorAuthKind } from "./parse.js";
import { sanitizeChildEnv } from "./runner.js";
import { createGrokMcpServer } from "./server.js";
import { bridgeConfigured, poolMode, registerOpenAi, requireBridgeAuth, uiConfigured } from "./openai.js";
import { registerUi } from "./ui.js";

export async function startHttp(config: AppConfig): Promise<Server> {
  const jsonResponse = process.env.GROK_MCP_HTTP_JSON === "1";
  const mcp = createGrokMcpServer(config);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    enableJsonResponse: jsonResponse,
  });
  await mcp.connect(transport);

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

  const handle = async (
    req: express.Request,
    res: express.Response,
  ): Promise<void> => {
    try {
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
          id: null,
        });
      }
    }
  };

  app.post("/mcp", requireBridgeAuth, (req, res) => {
    void handle(req, res);
  });
  app.get("/mcp", requireBridgeAuth, (req, res) => {
    void handle(req, res);
  });
  app.delete("/mcp", requireBridgeAuth, (req, res) => {
    void handle(req, res);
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
