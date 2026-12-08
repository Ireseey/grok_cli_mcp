#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { startHttp } from "./http.js";
import { startStdio } from "./stdio.js";

const config = loadConfig();
for (const warning of config.warnings) console.error(`grok-cli-mcp: ${warning}`);

const wantHttp = process.argv.includes("--http") || config.transport === "http";

if (wantHttp) {
  await startHttp(config);
} else {
  await startStdio(config);
}
