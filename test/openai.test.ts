import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { startHttp } from "../src/http.js";
import { promptFromBody } from "../src/openai.js";
import { MOCK } from "./helpers.js";

const KEY = "bridge-test-key";
const POOL = "gsb-pool-test-key";

async function withBridge(fn: (base: string) => Promise<void>, extra: Record<string, string | undefined> = {}): Promise<void> {
  const previous = process.env.BRIDGE_ADMIN_KEY;
  const previousPool = process.env.BRIDGE_API_KEY;
  process.env.BRIDGE_ADMIN_KEY = extra.BRIDGE_ADMIN_KEY === undefined ? KEY : extra.BRIDGE_ADMIN_KEY;
  if ("BRIDGE_API_KEY" in extra) {
    if (extra.BRIDGE_API_KEY === undefined) delete process.env.BRIDGE_API_KEY;
    else process.env.BRIDGE_API_KEY = extra.BRIDGE_API_KEY;
  } else {
    delete process.env.BRIDGE_API_KEY;
  }
  process.env.GROK_BINARY = MOCK;
  const config = loadConfig({
    GROK_BINARY: MOCK,
    GROK_MCP_HOST: "127.0.0.1",
    GROK_MCP_PORT: "0",
    GROK_MCP_DEFAULT_MODEL: "grok-4.7",
    GROK_MCP_DEFAULT_EFFORT: "high",
    GROK_MCP_TRANSPORT: "http",
  });
  const server = await startHttp({ ...config, port: 0, host: "127.0.0.1" });
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("no port");
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    if (previous === undefined) delete process.env.BRIDGE_ADMIN_KEY;
    else process.env.BRIDGE_ADMIN_KEY = previous;
    if (previousPool === undefined) delete process.env.BRIDGE_API_KEY;
    else process.env.BRIDGE_API_KEY = previousPool;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("prompt folds chat messages and responses input", () => {
  assert.equal(
    promptFromBody({ messages: [{ role: "user", content: "ping" }] }),
    "user: ping",
  );
  assert.equal(promptFromBody({ input: "plain" }), "plain");
  assert.equal(
    promptFromBody({
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
    }),
    "user: hi",
  );
});

test("openai bridge requires BRIDGE_ADMIN_KEY and returns grok text", async () => {
  await withBridge(async (base) => {
    const missing = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "ping" }] }),
    });
    assert.equal(missing.status, 401);

    const chat = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    assert.equal(chat.status, 200);
    const chatBody = (await chat.json()) as {
      model: string;
      choices: Array<{ message: { content: string } }>;
    };
    assert.equal(chatBody.model, "grok-4.7");
    assert.equal(chatBody.choices[0]?.message.content, "mock-ok");

    const responses = await fetch(`${base}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: "grok-4.6", input: "hello" }),
    });
    assert.equal(responses.status, 200);
    const responseBody = (await responses.json()) as {
      model: string;
      status: string;
      output: Array<{ content: Array<{ text: string }> }>;
    };
    assert.equal(responseBody.model, "grok-4.6");
    assert.equal(responseBody.status, "completed");
    assert.equal(responseBody.output[0]?.content[0]?.text, "mock-ok");

    const stream = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ messages: [{ role: "user", content: "ping" }], stream: true }),
    });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type") ?? "", /text\/event-stream/);
    const raw = await stream.text();
    assert.match(raw, /mock-ok/);
    assert.match(raw, /\[DONE\]/);

    const health = (await (await fetch(`${base}/healthz`)).json()) as { bridge: boolean; ui: boolean; pool: string };
    assert.equal(health.bridge, true);
    assert.equal(health.ui, true);
    assert.equal(health.pool, "admin");
    assert.equal(JSON.stringify(health).includes(KEY), false);

    delete process.env.BRIDGE_ADMIN_KEY;
    const off = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } });
    assert.equal(off.status, 503);
  });
});

test("pool key owns /v1 and the admin key owns /ui", async () => {
  await withBridge(async (base) => {
    const page = await fetch(`${base}/ui`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.equal(html.includes(KEY), false);
    assert.equal(html.includes(POOL), false);
    assert.match(html, /管理密钥/);
    const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
    assert.ok(script);
    const dir = mkdtempSync(path.join(tmpdir(), "ui-script-"));
    const file = path.join(dir, "ui.js");
    writeFileSync(file, script);
    const check = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(check.status, 0, check.stderr);

    const noAdmin = await fetch(`${base}/ui/api/status`);
    assert.equal(noAdmin.status, 401);

    const adminOnApi = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } });
    assert.equal(adminOnApi.status, 401);

    const poolOnApi = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${POOL}` } });
    assert.equal(poolOnApi.status, 200);

    for (const method of ["GET", "POST", "DELETE"]) {
      const bare = await fetch(`${base}/v1/models`, { method });
      assert.equal(bare.status, 401, `${method} /v1/models without a key`);
      const admin = await fetch(`${base}/v1/models`, { method, headers: { authorization: `Bearer ${KEY}` } });
      assert.equal(admin.status, 401, `${method} /v1/models with the admin key`);
    }
    const unknownBare = await fetch(`${base}/v1/nope`, { method: "POST" });
    assert.equal(unknownBare.status, 401);
    const postModels = await fetch(`${base}/v1/models`, { method: "POST", headers: { authorization: `Bearer ${POOL}` } });
    assert.equal(postModels.status, 200);
    const postModelsBody = (await postModels.json()) as { data: Array<{ id: string }> };
    assert.equal(postModelsBody.data[0]?.id, "grok-4.7");

    const status = await fetch(`${base}/ui/api/status`, { headers: { authorization: `Bearer ${KEY}` } });
    assert.equal(status.status, 200);
    const body = (await status.json()) as { pool: string; poolKey: string | null; model: string };
    assert.equal(body.pool, "api");
    assert.equal(body.poolKey, POOL);
    assert.equal(body.model, "grok-4.7");

    const chat = await fetch(`${base}/ui/api/chat`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "ping" }),
    });
    assert.equal(chat.status, 200);
    const chatBody = (await chat.json()) as { text: string };
    assert.equal(chatBody.text, "mock-ok");

    const usage = await fetch(`${base}/ui/api/usage`, { headers: { authorization: `Bearer ${KEY}` } });
    assert.equal(usage.status, 200);
    const usageBody = (await usage.json()) as { text: string };
    assert.match(usageBody.text, /mock/);

    const health = (await (await fetch(`${base}/healthz`)).json()) as { pool: string };
    assert.equal(health.pool, "api");
    assert.equal(JSON.stringify(health).includes(POOL), false);
    assert.equal(JSON.stringify(health).includes(KEY), false);
  }, { BRIDGE_API_KEY: POOL });
});
