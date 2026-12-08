import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { AppConfig } from "./config.js";
import { createGrokMcpServer } from "./server.js";

export async function startStdio(config: AppConfig): Promise<void> {
  const server = createGrokMcpServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `grok-cli-mcp stdio ready model=${config.defaultModel} effort=${config.defaultEffort} ceiling=${config.permissionCeiling} binary=${config.grokBinary}`,
  );
}
