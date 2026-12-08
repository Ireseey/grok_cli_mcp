#!/usr/bin/env node
/**
 * Container smoke: compiled server starts, mock grok proves argv, and the
 * real CLI's `grok models` returns a structured result when logged out.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const image = process.env.GROK_MCP_TEST_IMAGE || "grok-cli-mcp:test";
const mock = path.join(root, "scripts/mock-grok.mjs");

function hostEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

async function withDocker(args, fn) {
  const transport = new StdioClientTransport({
    command: "docker",
    args: ["run", "--rm", "-i", ...args, image],
    cwd: root,
    env: hostEnv(),
    stderr: "pipe",
  });
  const client = new Client({ name: "docker-smoke", version: "0.0.0" });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
}

function bodyOf(result) {
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  return JSON.parse(text);
}

await withDocker(
  [
    "-e",
    "GROK_BINARY=/opt/mock-grok.mjs",
    "-e",
    "GROK_MCP_DEFAULT_MODEL=grok-4.7",
    "-e",
    "GROK_MCP_DEFAULT_EFFORT=high",
    "-e",
    "GROK_MCP_PERMISSION_CEILING=default",
    "-v",
    `${mock}:/opt/mock-grok.mjs:ro`,
  ],
  async (client) => {
    const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
    const expected = [
      "grok_continue",
      "grok_models",
      "grok_query",
      "grok_resume",
      "grok_review",
      "grok_sessions",
      "grok_usage",
    ];
    if (names.join() !== expected.join()) throw new Error(`tools mismatch: ${names.join(",")}`);

    const query = bodyOf(await client.callTool({ name: "grok_query", arguments: { prompt: "container" } }));
    const argv = query.argv;
    if (query.ok !== true) throw new Error(`query failed: ${query.text}`);
    if (argv[argv.indexOf("-m") + 1] !== "grok-4.7") throw new Error("default model was not grok-4.7");
    if (argv[argv.indexOf("--effort") + 1] !== "high") throw new Error("default effort was not high");
    const echoed = JSON.parse(query.stdout).echoArgv;
    if (echoed[echoed.indexOf("-m") + 1] !== "grok-4.7") throw new Error("mock did not see -m grok-4.7");

    const override = bodyOf(
      await client.callTool({
        name: "grok_query",
        arguments: { prompt: "override", model: "grok-4.5", effort: "low", session_id: "sess-1" },
      }),
    );
    const overArgv = override.argv;
    if (overArgv[overArgv.indexOf("-m") + 1] !== "grok-4.5") throw new Error("model override failed");
    if (overArgv[overArgv.indexOf("--effort") + 1] !== "low") throw new Error("effort override failed");
    if (overArgv[overArgv.indexOf("--resume") + 1] !== "sess-1") throw new Error("resume was not forwarded");

    const continued = bodyOf(await client.callTool({ name: "grok_continue", arguments: { prompt: "next" } }));
    if (!continued.argv.includes("--continue")) throw new Error("continue flag missing");

    const resumed = bodyOf(
      await client.callTool({
        name: "grok_resume",
        arguments: { session_id: "01a2530c-87bb-70c3-950f-9ec180ca1c51", effort: "xhigh" },
      }),
    );
    const resumeArgv = resumed.argv;
    if (resumeArgv[resumeArgv.indexOf("--resume") + 1] !== "01a2530c-87bb-70c3-950f-9ec180ca1c51") {
      throw new Error("grok_resume did not pass session id");
    }
    if (resumeArgv[resumeArgv.indexOf("--effort") + 1] !== "xhigh") throw new Error("resume effort missing");

    const models = bodyOf(await client.callTool({ name: "grok_models", arguments: {} }));
    if (JSON.stringify(models.argv) !== JSON.stringify(["--no-leader", "models"])) {
      throw new Error(`models argv mismatch: ${JSON.stringify(models.argv)}`);
    }

    const sessions = bodyOf(await client.callTool({ name: "grok_sessions", arguments: { limit: 2 } }));
    if (JSON.stringify(sessions.argv) !== JSON.stringify(["--no-leader", "sessions", "list", "--limit", "2"])) {
      throw new Error(`sessions argv mismatch: ${JSON.stringify(sessions.argv)}`);
    }

    const usage = bodyOf(await client.callTool({ name: "grok_usage", arguments: {} }));
    if (JSON.stringify(usage.argv) !== JSON.stringify(["--no-leader", "usage", "--json"])) {
      throw new Error(`usage argv mismatch: ${JSON.stringify(usage.argv)}`);
    }
  },
);

await withDocker(
  ["-e", "HOME=/tmp/grok-unauth", "-e", "GROK_MCP_DEFAULT_MODEL=grok-4.7"],
  async (client) => {
    const result = await client.callTool({ name: "grok_models", arguments: {} });
    const body = bodyOf(result);
    const text = `${body.text ?? ""}\n${body.stderr ?? ""}`;
    if (typeof body.ok !== "boolean") throw new Error("models payload missing ok");
    if (!/authenticated|model|error|login|invalid/i.test(text)) {
      throw new Error(`unexpected models output: ${text.slice(0, 500)}`);
    }
    if (/not authenticated/i.test(String(body.text ?? "")) && result.isError !== true) {
      throw new Error("unauthenticated models call was not reported as an error");
    }
  },
);

console.error("docker smoke ok");
