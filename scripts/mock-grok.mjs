#!/usr/bin/env node
/**
 * Stand-in for the grok binary. Records argv and prints the JSON shape
 * documented for `grok --output-format json`, or a plain models/sessions listing.
 */
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const cmd = args.filter((item) => item !== "--no-leader");
const log = process.env.GROK_MOCK_LOG;
if (log) appendFileSync(log, `${JSON.stringify(args)}\n`);

const sleepMs = Number(process.env.GROK_MOCK_SLEEP_MS || "0");
if (Number.isFinite(sleepMs) && sleepMs > 0) {
  await new Promise((resolve) => setTimeout(resolve, sleepMs));
}

function has(flag) {
  return args.includes(flag);
}

if (cmd[0] === "whoami") {
  if (process.env.GROK_MOCK_UNAUTH === "1") {
    process.stdout.write(
      `${JSON.stringify({
        status: "unauthenticated",
        isAuthenticated: false,
        hasAccessToken: false,
        hasRefreshToken: false,
        message: "Not logged in",
      })}\n`,
    );
    process.exit(0);
  }
  process.stdout.write(
    `${JSON.stringify({
      status: "authenticated",
      isAuthenticated: true,
      hasAccessToken: true,
      hasRefreshToken: true,
      message: "Logged in",
    })}\n`,
  );
  process.exit(0);
}

if (args.includes("--version")) {
  process.stdout.write("grok 2.0.15 (mock, public 1.0.106) [unified]\n");
  process.exit(0);
}

if (cmd[0] === "usage") {
  process.stdout.write(`${JSON.stringify({ plan: "mock", source: "usage" })}\n`);
  process.exit(0);
}

if (cmd[0] === "models") {
  if (process.env.GROK_MOCK_UNAUTH === "1") {
    process.stdout.write(
      "You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n",
    );
    process.exit(0);
  }
  process.stdout.write(
    "Default model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.5\n",
  );
  process.exit(0);
}

if (cmd[0] === "sessions") {
  process.stdout.write(
    "SESSION ID                            SUMMARY\n11111111-1111-4111-8111-111111111111  mock session\n",
  );
  process.exit(0);
}

if (has("-p") || has("--single")) {
  if (process.env.GROK_MOCK_MODE === "plain") {
    process.stdout.write("plain text fallback from grok\n");
    process.exit(0);
  }
  if (process.env.GROK_MOCK_MODE === "error-json") {
    process.stdout.write(
      JSON.stringify({ type: "error", message: "mock cli rejected the call", cwd: "/tmp" }),
    );
    process.exit(1);
  }
  if (process.env.GROK_MOCK_MODE === "stream") {
    process.stdout.write(
      [
        JSON.stringify({ type: "text", data: "hello " }),
        JSON.stringify({ type: "text", data: "world" }),
        JSON.stringify({
          type: "end",
          stopReason: "end_turn",
          sessionId: "22222222-2222-4222-8222-222222222222",
        }),
      ].join("\n") + "\n",
    );
    process.exit(0);
  }
  if (process.env.GROK_MOCK_MODE === "bwrap") {
    process.stderr.write("bwrap: Creating new namespace failed: Operation not permitted\n");
    process.exit(1);
  }
  process.stdout.write(
    JSON.stringify({
      text: "mock-ok",
      stopReason: "end_turn",
      sessionId: "11111111-1111-4111-8111-111111111111",
      echoArgv: args,
    }),
  );
  process.exit(0);
}

process.stderr.write(`mock-grok: unrecognized invocation: ${args.join(" ")}\n`);
process.exit(2);
