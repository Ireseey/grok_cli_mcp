import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHeadlessArgs, buildModelsArgs, buildSessionsArgs, permissionArgs } from "../src/argv.js";
import { HARD_DEFAULT_MODEL, loadConfig } from "../src/config.js";
import { parseGrokOutput } from "../src/parse.js";

function config(overrides: Record<string, string> = {}) {
  return loadConfig({
    ...overrides,
  });
}

test("unset model env forces grok-4.7 and high effort", () => {
  const cfg = config({});
  assert.equal(cfg.defaultModel, HARD_DEFAULT_MODEL);
  assert.equal(cfg.defaultModel, "grok-4.7");
  assert.equal(cfg.defaultEffort, "high");
  const built = buildHeadlessArgs({ prompt: "hello" }, cfg);
  assert.deepEqual(built.args.slice(0, 10), [
    "--no-auto-update",
    "--no-alt-screen",
    "--output-format",
    "json",
    "-m",
    "grok-4.7",
    "--effort",
    "high",
    "-p",
    "hello",
  ]);
  assert.equal(built.args.includes("--always-approve"), false);
  assert.equal(built.args.includes("--sandbox"), false);
});

test("explicit model and effort override the defaults", () => {
  const built = buildHeadlessArgs(
    { prompt: "review me", model: "grok-4.5", effort: "low" },
    config({ GROK_MCP_DEFAULT_MODEL: "grok-4.7", GROK_MCP_DEFAULT_EFFORT: "max" }),
  );
  assert.equal(built.model, "grok-4.5");
  assert.equal(built.effort, "low");
  assert.equal(built.args[built.args.indexOf("-m") + 1], "grok-4.5");
  assert.equal(built.args[built.args.indexOf("--effort") + 1], "low");
});

test("blank model still falls back to grok-4.7", () => {
  const built = buildHeadlessArgs({ prompt: "x", model: "   " }, config({}));
  assert.equal(built.model, "grok-4.7");
});

test("invalid env model falls back to grok-4.7", () => {
  const cfg = config({ GROK_MCP_DEFAULT_MODEL: "--always-approve" });
  assert.equal(cfg.defaultModel, "grok-4.7");
  assert.ok(cfg.warnings.length > 0);
});

test("session resume, continue, and new session flags", () => {
  const cfg = config({});
  const resume = buildHeadlessArgs({ prompt: "next", sessionId: "01a2530c-87bb-70c3-950f-9ec180ca1c51" }, cfg);
  assert.ok(resume.args.includes("--resume"));
  assert.equal(resume.args.at(-1), "01a2530c-87bb-70c3-950f-9ec180ca1c51");
  assert.equal(resume.args.includes("--continue"), false);
  assert.equal(resume.args.includes("--session-id"), false);

  const cont = buildHeadlessArgs({ prompt: "next", continueSession: true }, cfg);
  assert.equal(cont.args.at(-1), "--continue");
  assert.equal(cont.args.includes("--resume"), false);

  const created = buildHeadlessArgs(
    {
      prompt: "next",
      newSession: true,
      sessionId: "11111111-1111-4111-8111-111111111111",
    },
    cfg,
  );
  assert.equal(created.args[created.args.indexOf("--session-id") + 1], "11111111-1111-4111-8111-111111111111");

  assert.throws(
    () => buildHeadlessArgs({ prompt: "next", continueSession: true, sessionId: "abc" }, cfg),
    /cannot be combined/,
  );
});

test("cwd and effort max are forwarded as separate argv entries", () => {
  const built = buildHeadlessArgs(
    { prompt: 'say "hi" && rm -rf /', effort: "max", cwd: "/workspace/repo" },
    config({}),
  );
  assert.equal(built.args[built.args.indexOf("-p") + 1], 'say "hi" && rm -rf /');
  assert.equal(built.args[built.args.indexOf("--effort") + 1], "max");
  assert.equal(built.args[built.args.indexOf("--cwd") + 1], "/workspace/repo");
});

test("permission ceiling maps to grok flags and review stays read-only", () => {
  assert.deepEqual(permissionArgs("default", "query"), []);
  assert.deepEqual(permissionArgs("yolo", "query"), ["--always-approve"]);
  const readOnly = permissionArgs("read-only", "query");
  assert.ok(readOnly.includes("--sandbox"));
  assert.ok(readOnly.includes("read-only"));
  assert.ok(readOnly.includes("--permission-mode"));
  assert.ok(readOnly.includes("dontAsk"));
  assert.equal(readOnly.includes("--always-approve"), false);

  const review = buildHeadlessArgs(
    { prompt: "review", kind: "review" },
    config({ GROK_MCP_PERMISSION_CEILING: "yolo" }),
  );
  assert.equal(review.args.includes("--always-approve"), false);
  assert.equal(review.args[review.args.indexOf("--sandbox") + 1], "read-only");
  assert.ok(review.args.includes("Bash(git diff*)"));
});

test("models and sessions argv", () => {
  assert.deepEqual(buildModelsArgs(), ["models"]);
  assert.deepEqual(buildSessionsArgs({}), ["sessions", "list"]);
  assert.deepEqual(buildSessionsArgs({ query: "login", limit: 5 }), [
    "sessions",
    "search",
    "login",
    "--limit",
    "5",
  ]);
  assert.deepEqual(buildSessionsArgs({ all: true, limit: 2 }), [
    "sessions",
    "list",
    "--limit",
    "2",
    "--all",
  ]);
  assert.throws(() => buildSessionsArgs({ query: "x", all: true }), /only valid/);
});

test("json output extracts text and sessionId; garbage falls back to plain text", () => {
  const parsed = parseGrokOutput(
    JSON.stringify({
      text: "Here's a summary",
      stopReason: "end_turn",
      sessionId: "abc123",
    }),
    "json",
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.parsed, true);
  assert.equal(parsed.text, "Here's a summary");
  assert.equal(parsed.sessionId, "abc123");

  const error = parseGrokOutput(
    JSON.stringify({ type: "error", message: "unknown effort level 'nope'", cwd: "/workspace" }),
    "json",
  );
  assert.equal(error.ok, false);
  assert.match(error.text, /unknown effort/);

  const fallback = parseGrokOutput("not json, just prose", "json");
  assert.equal(fallback.parsed, false);
  assert.equal(fallback.ok, true);
  assert.equal(fallback.text, "not json, just prose");

  const stream = parseGrokOutput(
    [
      JSON.stringify({ type: "text", data: "hello " }),
      JSON.stringify({ type: "text", data: "world" }),
      JSON.stringify({ type: "end", sessionId: "sess-9", stopReason: "end_turn" }),
    ].join("\n"),
    "streaming-json",
  );
  assert.equal(stream.text, "hello world");
  assert.equal(stream.sessionId, "sess-9");
  assert.equal(stream.ok, true);
});
