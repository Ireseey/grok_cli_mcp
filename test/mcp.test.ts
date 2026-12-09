import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadConfig } from "../src/config.js";
import { startHttp } from "../src/http.js";
import { MOCK, tempHome, toolJson, withStdioServer } from "./helpers.js";

test("stdio server lists tools and forces grok-4.7 plus effort", async () => {
  await withStdioServer({}, async (client) => {
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      "grok_continue",
      "grok_models",
      "grok_query",
      "grok_resume",
      "grok_review",
      "grok_sessions",
      "grok_usage",
    ]);

    const result = await client.callTool({ name: "grok_query", arguments: { prompt: "ping" } });
    const body = toolJson(result);
    assert.equal(body.ok, true);
    assert.equal(body.model, "grok-4.7");
    assert.equal(body.effort, "high");
    assert.equal(body.sessionId, "11111111-1111-4111-8111-111111111111");
    const argv = body.argv as string[];
    assert.equal(argv[argv.indexOf("-m") + 1], "grok-4.7");
    assert.equal(argv[argv.indexOf("--effort") + 1], "high");
    assert.equal(argv[argv.indexOf("-p") + 1], "ping");
    const echo = JSON.parse(String(body.stdout)).echoArgv as string[];
    assert.deepEqual(echo, argv);
  });
});

test("query forwards model, effort, cwd, and resume", async () => {
  await withStdioServer({ GROK_MCP_PERMISSION_CEILING: "yolo" }, async (client) => {
    const result = await client.callTool({
      name: "grok_query",
      arguments: {
        prompt: "keep going",
        model: "grok-4.5",
        effort: "xhigh",
        session_id: "sess-title",
        cwd: process.cwd(),
      },
    });
    const body = toolJson(result);
    const argv = body.argv as string[];
    assert.equal(argv[argv.indexOf("-m") + 1], "grok-4.5");
    assert.equal(argv[argv.indexOf("--effort") + 1], "xhigh");
    assert.equal(argv[argv.indexOf("--resume") + 1], "sess-title");
    assert.equal(argv[argv.indexOf("--cwd") + 1], process.cwd());
    assert.ok(argv.includes("--always-approve"));
    assert.equal(argv.includes("--sandbox"), false);
  });
});

test("public OIDC auth.json is not treated as a missing mount and tokens stay out of the payload", async () => {
  const grokHome = tempHome();
  mkdirSync(grokHome, { recursive: true });
  writeFileSync(
    path.join(grokHome, "auth.json"),
    JSON.stringify({
      "https://auth.x.ai::client": {
        key: "super-secret-access-token",
        refresh_token: "super-secret-refresh-token",
        auth_mode: "oidc",
      },
    }),
  );
  await withStdioServer({ GROK_MOCK_UNAUTH: "1", GROK_HOME: grokHome, HOME: "/root" }, async (client) => {
    const models = await client.callTool({ name: "grok_models", arguments: {} });
    assert.equal(models.isError, true);
    const body = toolJson(models);
    const packed = JSON.stringify(body);
    assert.equal(packed.includes("super-secret-access-token"), false);
    assert.equal(packed.includes("super-secret-refresh-token"), false);
    assert.doesNotMatch(String(body.hint), /No .+auth\.json/);
    assert.match(String(body.hint), /device-auth/);
    assert.match(String(body.hint), /hasAccessToken=false/);
    const authFile = body.authFile as { tokenFields?: Record<string, string[]> };
    const fields = authFile.tokenFields?.["https://auth.x.ai::client"] ?? [];
    assert.deepEqual(fields, ["key", "refresh_token"]);
  });
});

test("continue and resume tools pass the matching session flags", async () => {
  await withStdioServer({ GROK_MCP_DEFAULT_EFFORT: "max" }, async (client) => {
    const continued = toolJson(
      await client.callTool({ name: "grok_continue", arguments: { prompt: "more" } }),
    );
    const continueArgv = continued.argv as string[];
    assert.ok(continueArgv.includes("--continue"));
    assert.equal(continueArgv.includes("--resume"), false);
    assert.equal(continueArgv[continueArgv.indexOf("--effort") + 1], "max");
    assert.equal(continueArgv[continueArgv.indexOf("-m") + 1], "grok-4.7");
    assert.equal(continueArgv[continueArgv.indexOf("-p") + 1], "more");

    const resumed = toolJson(
      await client.callTool({
        name: "grok_resume",
        arguments: { session_id: "01a2530c-87bb-70c3-950f-9ec180ca1c51" },
      }),
    );
    const resumeArgv = resumed.argv as string[];
    assert.equal(resumeArgv[resumeArgv.indexOf("--resume") + 1], "01a2530c-87bb-70c3-950f-9ec180ca1c51");
    assert.equal(resumeArgv[resumeArgv.indexOf("-p") + 1], "Continue.");
    assert.equal(resumeArgv.includes("--continue"), false);
  });
});

test("continue combined with session_id is rejected before spawn", async () => {
  await withStdioServer({}, async (client) => {
    const result = await client.callTool({
      name: "grok_query",
      arguments: { prompt: "nope", continue: true, session_id: "abc" },
    });
    assert.equal(result.isError, true);
    const body = toolJson(result);
    assert.match(String(body.text), /cannot be combined/);
    assert.equal(body.argv, undefined);
  });
});

test("read-only ceiling and review never pass always-approve", async () => {
  await withStdioServer({ GROK_MCP_PERMISSION_CEILING: "read-only" }, async (client) => {
    const query = toolJson(await client.callTool({ name: "grok_query", arguments: { prompt: "look" } }));
    const argv = query.argv as string[];
    assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
    assert.equal(argv[argv.indexOf("--permission-mode") + 1], "dontAsk");
    assert.equal(argv.includes("--always-approve"), false);
  });

  await withStdioServer({ GROK_MCP_PERMISSION_CEILING: "yolo" }, async (client) => {
    const review = toolJson(
      await client.callTool({ name: "grok_review", arguments: { focus: "auth bypass" } }),
    );
    const argv = review.argv as string[];
    assert.equal(argv.includes("--always-approve"), false);
    assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
    assert.ok(argv.includes("Bash(git diff*)"));
    assert.match(argv[argv.indexOf("-p") + 1] as string, /auth bypass/);
    assert.equal(argv[argv.indexOf("-m") + 1], "grok-4.7");
  });
});

test("bwrap namespace failure is explained and read-only can skip the flag", async () => {
  await withStdioServer({ GROK_MOCK_MODE: "bwrap", GROK_MCP_PERMISSION_CEILING: "read-only" }, async (client) => {
    const result = await client.callTool({
      name: "grok_query",
      arguments: { prompt: "memory", effort: "xhigh", permission_mode: "read-only" },
    });
    assert.equal(result.isError, true);
    const body = toolJson(result);
    assert.match(String(body.text), /namespace/);
    assert.match(String(body.text), /不要改现有的 -v/);
    assert.equal((body.argv as string[])[(body.argv as string[]).indexOf("--sandbox") + 1], "read-only");
  });

  await withStdioServer(
    { GROK_MCP_PERMISSION_CEILING: "read-only", GROK_MCP_BWRAP_NAMESPACES: "0" },
    async (client) => {
      const body = toolJson(
        await client.callTool({
          name: "grok_query",
          arguments: { prompt: "memory", effort: "xhigh", permission_mode: "read-only" },
        }),
      );
      const argv = body.argv as string[];
      assert.equal(body.ok, true);
      assert.equal(body.sandboxEnforced, false);
      assert.equal(argv.includes("--sandbox"), false);
      assert.equal(argv[argv.indexOf("--permission-mode") + 1], "dontAsk");
      assert.equal(argv[argv.indexOf("--effort") + 1], "xhigh");
      assert.match(String(body.sandboxNote), /sandboxEnforced=false/);
    },
  );
});

test("plain output falls back when JSON parsing fails", async () => {
  await withStdioServer({ GROK_MOCK_MODE: "plain" }, async (client) => {
    const body = toolJson(await client.callTool({ name: "grok_query", arguments: { prompt: "plain please" } }));
    assert.equal(body.ok, true);
    assert.equal(body.parsed, false);
    assert.match(String(body.text), /plain text fallback/);
  });
});

test("cli error json is returned as a tool error", async () => {
  await withStdioServer({ GROK_MOCK_MODE: "error-json" }, async (client) => {
    const result = await client.callTool({ name: "grok_query", arguments: { prompt: "fail" } });
    assert.equal(result.isError, true);
    const body = toolJson(result);
    assert.equal(body.ok, false);
    assert.match(String(body.text), /rejected/);
  });
});

test("models and sessions tools call the matching subcommands", async () => {
  await withStdioServer({ GROK_MOCK_UNAUTH: "1" }, async (client) => {
    const models = await client.callTool({ name: "grok_models", arguments: {} });
    assert.equal(models.isError, true);
    const modelBody = toolJson(models);
    assert.equal(modelBody.unauthenticated, true);
    assert.match(String(modelBody.text), /not authenticated/i);
    assert.deepEqual(modelBody.argv, ["--no-leader", "models"]);
    const whoami = modelBody.whoami as { hasAccessToken?: boolean; hasRefreshToken?: boolean };
    assert.equal(whoami.hasAccessToken, false);
    assert.equal(whoami.hasRefreshToken, false);
    assert.match(String(modelBody.version), /\[unified\]/);
  });

  await withStdioServer({}, async (client) => {
    const sessions = toolJson(
      await client.callTool({ name: "grok_sessions", arguments: { query: "refactor", limit: 3 } }),
    );
    assert.equal(sessions.ok, true);
    assert.deepEqual(sessions.argv, ["--no-leader", "sessions", "search", "refactor", "--limit", "3"]);
  });
});

test("timeout kills a stuck grok process", async () => {
  await withStdioServer({ GROK_MOCK_SLEEP_MS: "5000", GROK_MCP_TIMEOUT_MS: "300" }, async (client) => {
    const result = await client.callTool({ name: "grok_query", arguments: { prompt: "slow" } });
    assert.equal(result.isError, true);
    const body = toolJson(result);
    assert.equal(body.timedOut, true);
  });
});

test("permission_mode alias stays inside the ceiling", async () => {
  await withStdioServer({ GROK_MCP_PERMISSION_CEILING: "yolo" }, async (client) => {
    const body = toolJson(
      await client.callTool({
        name: "grok_query",
        arguments: { prompt: "careful", permission_mode: "auto-review", no_plan: true },
      }),
    );
    const argv = body.argv as string[];
    assert.equal(body.permissionMode, "auto");
    assert.equal(argv[argv.indexOf("--permission-mode") + 1], "auto");
    assert.ok(argv.includes("--no-plan"));
    assert.equal(argv.includes("--always-approve"), false);
  });

  await withStdioServer({ GROK_MCP_PERMISSION_CEILING: "default" }, async (client) => {
    const result = await client.callTool({
      name: "grok_query",
      arguments: { prompt: "nope", permission_mode: "always-approve" },
    });
    assert.equal(result.isError, true);
    assert.match(String(toolJson(result).text), /exceeds/);
  });
});

test("streamable HTTP endpoint serves grok_query", async () => {
  const previousPool = process.env.BRIDGE_API_KEY;
  const previousAdmin = process.env.BRIDGE_ADMIN_KEY;
  process.env.BRIDGE_API_KEY = "gsb-http-test";
  process.env.BRIDGE_ADMIN_KEY = "admin-http-test";
  process.env.GROK_BINARY = MOCK;
  process.env.GROK_MCP_HTTP_JSON = "1";
  delete process.env.GROK_MCP_DEFAULT_MODEL;
  delete process.env.GROK_MCP_DEFAULT_EFFORT;
  const config = loadConfig({
    ...process.env,
    GROK_BINARY: MOCK,
    GROK_MCP_HTTP_JSON: "1",
    GROK_MCP_HOST: "127.0.0.1",
    GROK_MCP_PORT: "0",
    GROK_MCP_DEFAULT_MODEL: "grok-4.7",
    GROK_MCP_DEFAULT_EFFORT: "high",
  });
  const server = await startHttp({ ...config, port: 0, host: "127.0.0.1" });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const client = new Client({ name: "http-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`), {
    requestInit: { headers: { Authorization: "Bearer gsb-http-test" } },
  });
  try {
    await client.connect(transport);
    const body = toolJson(await client.callTool({ name: "grok_query", arguments: { prompt: "via http" } }));
    assert.equal(body.model, "grok-4.7");
    assert.equal((body.argv as string[])[(body.argv as string[]).indexOf("-p") + 1], "via http");
    const health = await fetch(`http://127.0.0.1:${address.port}/healthz`);
    assert.equal(health.status, 200);
    const healthBody = (await health.json()) as { model: string; sse: boolean };
    assert.equal(healthBody.model, "grok-4.7");
    assert.equal(healthBody.sse, false);
    assert.equal(JSON.stringify(healthBody).includes("gsb-http-test"), false);
    assert.equal(JSON.stringify(healthBody).includes("admin-http-test"), false);
  } finally {
    if (previousPool === undefined) delete process.env.BRIDGE_API_KEY;
    else process.env.BRIDGE_API_KEY = previousPool;
    if (previousAdmin === undefined) delete process.env.BRIDGE_ADMIN_KEY;
    else process.env.BRIDGE_ADMIN_KEY = previousAdmin;
    await client.close();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("BRIDGE_API_KEY gates POST GET and DELETE /mcp", async () => {
  const previousPool = process.env.BRIDGE_API_KEY;
  const previousAdmin = process.env.BRIDGE_ADMIN_KEY;
  const pool = "gsb-mcp-pool";
  const admin = "mcp-admin-key";
  process.env.BRIDGE_API_KEY = pool;
  process.env.BRIDGE_ADMIN_KEY = admin;
  process.env.GROK_BINARY = MOCK;
  const config = loadConfig({
    GROK_BINARY: MOCK,
    GROK_MCP_HOST: "127.0.0.1",
    GROK_MCP_PORT: "0",
    GROK_MCP_DEFAULT_MODEL: "grok-4.7",
    GROK_MCP_DEFAULT_EFFORT: "high",
    GROK_MCP_HTTP_JSON: "1",
  });
  const server = await startHttp({ ...config, port: 0, host: "127.0.0.1" });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const initBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "mcp-auth", version: "0" },
    },
  });

  async function call(method: "POST" | "GET" | "DELETE", authorization?: string): Promise<number> {
    const headers: Record<string, string> = {};
    if (method === "POST") {
      headers["content-type"] = "application/json";
      headers.accept = "application/json, text/event-stream";
    }
    if (method === "GET") headers.accept = "text/event-stream";
    if (authorization) headers.authorization = authorization;
    const response = await fetch(`${base}/mcp`, {
      method,
      headers,
      body: method === "POST" ? initBody : undefined,
    });
    await response.body?.cancel();
    return response.status;
  }

  try {
    assert.equal(await call("POST"), 401);
    assert.notEqual(await call("POST", `Bearer ${pool}`), 401);
    assert.equal(await call("POST", `Bearer ${admin}`), 401);

    assert.equal(await call("GET"), 401);
    assert.equal(await call("GET", `Bearer ${admin}`), 401);
    assert.notEqual(await call("GET", `Bearer ${pool}`), 401);

    assert.equal(await call("DELETE"), 401);
    assert.equal(await call("DELETE", `Bearer ${admin}`), 401);
    assert.notEqual(await call("DELETE", `Bearer ${pool}`), 401);

    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    const healthText = await health.text();
    assert.equal(healthText.includes(pool), false);
    assert.equal(healthText.includes(admin), false);

    delete process.env.BRIDGE_API_KEY;
    assert.equal(await call("POST"), 401);
    assert.notEqual(await call("POST", `Bearer ${admin}`), 401);
    assert.equal(await call("POST", `Bearer ${pool}`), 401);

    delete process.env.BRIDGE_ADMIN_KEY;
    assert.equal(await call("POST"), 503);
    assert.equal(await call("GET"), 503);
    assert.equal(await call("DELETE"), 503);
  } finally {
    if (previousPool === undefined) delete process.env.BRIDGE_API_KEY;
    else process.env.BRIDGE_API_KEY = previousPool;
    if (previousAdmin === undefined) delete process.env.BRIDGE_ADMIN_KEY;
    else process.env.BRIDGE_ADMIN_KEY = previousAdmin;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("each MCP session has its own transport and a closed one can be replaced", async () => {
  const previousPool = process.env.BRIDGE_API_KEY;
  const previousAdmin = process.env.BRIDGE_ADMIN_KEY;
  process.env.BRIDGE_API_KEY = "gsb-http-test";
  process.env.BRIDGE_ADMIN_KEY = "admin-http-test";
  process.env.GROK_BINARY = MOCK;
  process.env.GROK_MCP_HTTP_JSON = "1";
  const config = loadConfig({
    GROK_BINARY: MOCK,
    GROK_MCP_HTTP_JSON: "1",
    GROK_MCP_HOST: "127.0.0.1",
    GROK_MCP_PORT: "0",
    GROK_MCP_DEFAULT_MODEL: "grok-4.7",
    GROK_MCP_DEFAULT_EFFORT: "high",
  });
  const server = await startHttp({ ...config, port: 0, host: "127.0.0.1" });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const auth = { Authorization: "Bearer gsb-http-test" };

  function clientTransport(): StreamableHTTPClientTransport {
    return new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: auth } });
  }

  async function rpc(method: "POST" | "GET" | "DELETE", sessionId?: string, body?: unknown) {
    const headers: Record<string, string> = { ...auth };
    if (method === "POST") {
      headers["content-type"] = "application/json";
      headers.accept = "application/json, text/event-stream";
    }
    if (method === "GET") headers.accept = "text/event-stream";
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const response = await fetch(`${base}/mcp`, {
      method,
      headers,
      body: method === "POST" ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, text, session: response.headers.get("mcp-session-id") };
  }

  const init = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "reconnect", version: "0" },
    },
  };
  const left = new Client({ name: "left", version: "0.0.0" });
  const right = new Client({ name: "right", version: "0.0.0" });
  const leftTransport = clientTransport();
  const rightTransport = clientTransport();
  try {
    await left.connect(leftTransport);
    await right.connect(rightTransport);
    assert.ok(leftTransport.sessionId);
    assert.ok(rightTransport.sessionId);
    assert.notEqual(leftTransport.sessionId, rightTransport.sessionId);
    const leftCall = toolJson(await left.callTool({ name: "grok_query", arguments: { prompt: "left" } }));
    const rightCall = toolJson(await right.callTool({ name: "grok_query", arguments: { prompt: "right" } }));
    assert.equal((leftCall.argv as string[])[(leftCall.argv as string[]).indexOf("-p") + 1], "left");
    assert.equal((rightCall.argv as string[])[(rightCall.argv as string[]).indexOf("-p") + 1], "right");

    const again = await rpc("POST", leftTransport.sessionId, init);
    assert.equal(again.status, 400);
    assert.match(again.text, /already initialized/);

    const bare = await rpc("POST", undefined, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(bare.status, 400);
    const missing = await rpc("POST", "expired-session", { jsonrpc: "2.0", id: 3, method: "tools/list" });
    assert.equal(missing.status, 404);
    assert.match(missing.text, /Session not found/);
    assert.equal((await rpc("GET")).status, 400);
    assert.equal((await rpc("GET", "expired-session")).status, 404);
    assert.equal((await rpc("DELETE")).status, 400);
    assert.equal((await rpc("DELETE", "expired-session")).status, 404);

    const closedId = leftTransport.sessionId;
    assert.ok(closedId);
    await leftTransport.terminateSession();
    assert.equal((await rpc("POST", closedId, { jsonrpc: "2.0", id: 4, method: "tools/list" })).status, 404);
    const stillRight = toolJson(await right.callTool({ name: "grok_query", arguments: { prompt: "still-right" } }));
    assert.equal((stillRight.argv as string[])[(stillRight.argv as string[]).indexOf("-p") + 1], "still-right");

    const reopened = await rpc("POST", undefined, init);
    assert.equal(reopened.status, 200);
    assert.ok(reopened.session);
    assert.notEqual(reopened.session, closedId);
    assert.notEqual(reopened.session, rightTransport.sessionId);

    const third = new Client({ name: "third", version: "0.0.0" });
    const thirdTransport = clientTransport();
    await third.connect(thirdTransport);
    const thirdCall = toolJson(await third.callTool({ name: "grok_query", arguments: { prompt: "third" } }));
    assert.equal((thirdCall.argv as string[])[(thirdCall.argv as string[]).indexOf("-p") + 1], "third");
    await third.close();

    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal((await health.text()).includes("gsb-http-test"), false);
  } finally {
    await left.close().catch(() => undefined);
    await right.close().catch(() => undefined);
    if (previousPool === undefined) delete process.env.BRIDGE_API_KEY;
    else process.env.BRIDGE_API_KEY = previousPool;
    if (previousAdmin === undefined) delete process.env.BRIDGE_ADMIN_KEY;
    else process.env.BRIDGE_ADMIN_KEY = previousAdmin;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
