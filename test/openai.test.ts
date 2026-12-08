import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { startHttp } from "../src/http.js";
import { promptFromBody } from "../src/openai.js";
import { MOCK } from "./helpers.js";

const KEY = "bridge-test-key";

async function withBridge(fn: (base: string) => Promise<void>): Promise<void> {
  const previous = process.env.BRIDGE_ADMIN_KEY;
  process.env.BRIDGE_ADMIN_KEY = KEY;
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

    const health = (await (await fetch(`${base}/healthz`)).json()) as { bridge: boolean };
    assert.equal(health.bridge, true);
    assert.equal(JSON.stringify(health).includes(KEY), false);

    delete process.env.BRIDGE_ADMIN_KEY;
    const off = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } });
    assert.equal(off.status, 503);
  });
});
