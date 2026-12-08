import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MOCK = path.join(ROOT, "scripts/mock-grok.mjs");
export const TSX = path.join(ROOT, "node_modules/tsx/dist/cli.mjs");

export function childEnv(extra: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (/API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key)) continue;
    env[key] = value;
  }
  delete env.GROK_MCP_DEFAULT_MODEL;
  delete env.GROK_MCP_DEFAULT_EFFORT;
  delete env.GROK_MCP_PERMISSION_CEILING;
  delete env.GROK_BINARY;
  delete env.GROK_MOCK_MODE;
  delete env.GROK_MOCK_UNAUTH;
  delete env.GROK_MOCK_SLEEP_MS;
  delete env.GROK_MCP_TIMEOUT_MS;
  delete env.GROK_MCP_TRANSPORT;
  delete env.GROK_MCP_HTTP_JSON;
  delete env.GROK_MCP_BWRAP_NAMESPACES;
  delete env.GROK_MCP_REQUIRE_BWRAP;
  delete env.GROK_MCP_CLI;
  delete env.GROK_LEGACY_BINARY;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

export async function withStdioServer(
  extra: Record<string, string | undefined>,
  fn: (client: Client) => Promise<void>,
  command: { command: string; args: string[] } = { command: process.execPath, args: [TSX, "src/index.ts"] },
): Promise<void> {
  const transport = new StdioClientTransport({
    command: command.command,
    args: command.args,
    cwd: ROOT,
    env: childEnv({
      GROK_BINARY: MOCK,
      ...extra,
    }),
    stderr: "pipe",
  });
  const client = new Client({ name: "grok-cli-mcp-test", version: "0.0.0" });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
}

export function tempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "grok-mcp-home-"));
}

export function toolText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const block = result.content?.find((item) => item.type === "text");
  return block?.text ?? "";
}

export function toolJson(result: { content?: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  return JSON.parse(toolText(result)) as Record<string, unknown>;
}
