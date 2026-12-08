#!/usr/bin/env node
/**
 * Smoke the compiled dist entry (not tsx) against the mock grok binary.
 * Runs after `npm run build` and does not need Docker.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value === undefined) continue;
  if (/API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key)) continue;
  env[key] = value;
}
delete env.GROK_MCP_DEFAULT_MODEL;
delete env.GROK_MCP_DEFAULT_EFFORT;
env.GROK_BINARY = path.join(root, "scripts/mock-grok.mjs");
env.GROK_MCP_PERMISSION_CEILING = "default";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist/index.js")],
  cwd: root,
  env,
  stderr: "pipe",
});
const client = new Client({ name: "dist-smoke", version: "0.0.0" });

try {
  await client.connect(transport);
  const result = await client.callTool({
    name: "grok_query",
    arguments: { prompt: "dist", effort: "max", session_id: "dist-session" },
  });
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  const body = JSON.parse(text);
  const argv = body.argv;
  const model = argv[argv.indexOf("-m") + 1];
  const effort = argv[argv.indexOf("--effort") + 1];
  const resume = argv[argv.indexOf("--resume") + 1];
  if (result.isError || body.ok !== true || model !== "grok-4.7" || effort !== "max" || resume !== "dist-session") {
    console.error(JSON.stringify(body, null, 2));
    throw new Error(`dist smoke failed model=${model} effort=${effort} resume=${resume}`);
  }
  const echoed = JSON.parse(body.stdout).echoArgv;
  if (echoed[echoed.indexOf("-m") + 1] !== "grok-4.7") {
    throw new Error("mock did not observe -m grok-4.7");
  }
  console.error("dist smoke ok: -m grok-4.7 --effort max --resume dist-session");
} finally {
  await client.close();
}
