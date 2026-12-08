import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildHeadlessArgs, buildModelsArgs, buildSessionsArgs, buildUsageArgs, permissionArgs } from "../src/argv.js";
import { HARD_DEFAULT_MODEL, LEGACY_BINARY, UNIFIED_BINARY, loadConfig } from "../src/config.js";
import { describeAuthFile, explainAuthFailure, explainBwrapFailure, explainEffortIgnored, explainLegacyAuth, explainLegacyUsage, parseGrokOutput, parseModelIds, cursorAuthKind } from "../src/parse.js";
import { sanitizeChildEnv } from "../src/runner.js";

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
  assert.equal(cfg.cliChannel, "unified");
  const built = buildHeadlessArgs({ prompt: "hello" }, cfg);
  assert.deepEqual(built.args.slice(0, 11), [
    "--no-leader",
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
  assert.deepEqual(permissionArgs("always-approve", "query"), ["--always-approve"]);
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
  assert.deepEqual(buildModelsArgs(), ["--no-leader", "models"]);
  assert.deepEqual(buildSessionsArgs({}), ["--no-leader", "sessions", "list"]);
  assert.deepEqual(buildSessionsArgs({ query: "login", limit: 5 }), [
    "--no-leader",
    "sessions",
    "search",
    "login",
    "--limit",
    "5",
  ]);
  assert.deepEqual(buildSessionsArgs({ all: true, limit: 2 }), [
    "--no-leader",
    "sessions",
    "list",
    "--limit",
    "2",
    "--all",
  ]);
  assert.throws(() => buildSessionsArgs({ query: "x", all: true }), /only valid/);
});

test("read-only skips --sandbox when the container cannot create namespaces", () => {
  const previous = process.env.GROK_MCP_BWRAP_NAMESPACES;
  const required = process.env.GROK_MCP_REQUIRE_BWRAP;
  process.env.GROK_MCP_BWRAP_NAMESPACES = "0";
  delete process.env.GROK_MCP_REQUIRE_BWRAP;
  try {
    const built = buildHeadlessArgs(
      { prompt: "memory", permissionMode: "read-only", effort: "xhigh" },
      config({ GROK_MCP_PERMISSION_CEILING: "read-only" }),
    );
    assert.equal(built.args.includes("--sandbox"), false);
    assert.equal(built.args[0], "--no-leader");
    assert.equal(built.args[built.args.indexOf("--effort") + 1], "xhigh");
    assert.equal(built.args[built.args.indexOf("--permission-mode") + 1], "dontAsk");
    assert.equal(built.sandboxEnforced, false);
    assert.match(built.sandboxNote ?? "", /namespace/);
    assert.equal(built.permissionMode, "read-only");
    process.env.GROK_MCP_REQUIRE_BWRAP = "1";
    assert.throws(
      () =>
        buildHeadlessArgs(
          { prompt: "memory", permissionMode: "read-only" },
          config({ GROK_MCP_PERMISSION_CEILING: "read-only" }),
        ),
      /REQUIRE_BWRAP/,
    );
  } finally {
    if (previous === undefined) delete process.env.GROK_MCP_BWRAP_NAMESPACES;
    else process.env.GROK_MCP_BWRAP_NAMESPACES = previous;
    if (required === undefined) delete process.env.GROK_MCP_REQUIRE_BWRAP;
    else process.env.GROK_MCP_REQUIRE_BWRAP = required;
  }
});

test("always-approve and auto-review map onto CLI flags without changing the old ceilings", () => {
  const yolo = loadConfig({ GROK_MCP_PERMISSION_CEILING: "always-approve" });
  assert.equal(yolo.permissionCeiling, "always-approve");
  const built = buildHeadlessArgs({ prompt: "go" }, yolo);
  assert.equal(built.permissionMode, "always-approve");
  assert.ok(built.args.includes("--always-approve"));

  const auto = loadConfig({ GROK_MCP_PERMISSION_CEILING: "auto-review" });
  assert.equal(auto.permissionCeiling, "auto");
  const autoArgs = buildHeadlessArgs({ prompt: "go" }, auto).args;
  assert.equal(autoArgs[autoArgs.indexOf("--permission-mode") + 1], "auto");
  assert.equal(autoArgs.includes("--always-approve"), false);

  const perCall = buildHeadlessArgs(
    { prompt: "go", permissionMode: "auto-review", noPlan: true },
    loadConfig({ GROK_MCP_PERMISSION_CEILING: "yolo" }),
  );
  assert.equal(perCall.permissionMode, "auto");
  assert.equal(perCall.args[perCall.args.indexOf("--permission-mode") + 1], "auto");
  assert.ok(perCall.args.includes("--no-plan"));
  assert.equal(perCall.args.includes("--always-approve"), false);

  assert.throws(
    () =>
      buildHeadlessArgs(
        { prompt: "go", permissionMode: "always-approve" },
        loadConfig({ GROK_MCP_PERMISSION_CEILING: "read-only" }),
      ),
    /exceeds/,
  );
  const planned = buildHeadlessArgs({ prompt: "go", permissionMode: "plan" }, loadConfig({}));
  assert.equal(planned.permissionMode, "plan");
  assert.equal(planned.args[planned.args.indexOf("--permission-mode") + 1], "plan");
  const edits = buildHeadlessArgs(
    { prompt: "go", permissionMode: "acceptEdits", sandbox: "workspace" },
    loadConfig({}),
  );
  assert.equal(edits.permissionMode, "acceptEdits");
  assert.equal(edits.args[edits.args.indexOf("--permission-mode") + 1], "acceptEdits");
  assert.equal(edits.args[edits.args.indexOf("--sandbox") + 1], "workspace");
  assert.throws(
    () => buildHeadlessArgs({ prompt: "go", permissionMode: "plan", noPlan: true }, loadConfig({})),
    /cannot be combined/,
  );
});

test("unreadable legacy auth.json is not reported as a missing mount", () => {
  const hint = explainAuthFailure(
    "WARN auth: can't read the login store error=invalid type: string, expected struct StoredLogin",
    true,
    "/root/.grok/auth.json",
  );
  assert.match(hint, /grok login/);
  assert.doesNotMatch(hint, /No \/root\/\.grok\/auth\.json/);
  const missing = explainAuthFailure("You are not authenticated.", false, "/root/.grok/auth.json");
  assert.match(missing, /Mount/);
  const present = explainAuthFailure("You are not authenticated.", true, "/root/.grok/auth.json");
  assert.match(present, /普通终端/);
  const dir = mkdtempSync(path.join(tmpdir(), "auth-shape-"));
  const file = path.join(dir, "auth.json");
  writeFileSync(file, JSON.stringify({ access_token: "secret-token", nested: { refresh_token: "x" } }));
  const shape = describeAuthFile(file);
  assert.equal(shape.exists, true);
  assert.deepEqual(shape.keys, ["access_token", "nested"]);
  assert.equal(shape.valueTypes?.access_token, "string:12");
  assert.equal(shape.valueTypes?.nested, "object:refresh_token");
  assert.equal(JSON.stringify(shape).includes("secret-token"), false);
  const bwrap = explainBwrapFailure("bwrap: Creating new namespace failed: Operation not permitted");
  assert.match(bwrap ?? "", /不要改现有的 -v/);
  const effort = explainEffortIgnored(
    "Grok 4.7 has no effort levels; ignoring --effort/--reasoning-effort xhigh",
  );
  assert.match(effort ?? "", /Plus/);
  assert.match(effort ?? "", /SuperGrok/);
  assert.equal(explainEffortIgnored("ok"), undefined);
  const sessionDir = mkdtempSync(path.join(tmpdir(), "cursor-session-"));
  writeFileSync(
    path.join(sessionDir, "auth.json"),
    JSON.stringify({ "cursor::session": { key: "cursor-secret", refresh_token: "cursor-refresh" } }),
  );
  const session = describeAuthFile(path.join(sessionDir, "auth.json"));
  assert.deepEqual(session.keys, ["cursor::session"]);
  assert.deepEqual(session.tokenFields?.["cursor::session"], ["key", "refresh_token"]);
  assert.equal(JSON.stringify(session).includes("cursor-secret"), false);
  assert.equal(cursorAuthKind({}, sessionDir), "session");
});

test("legacy channel selects grok-legacy and leaves a custom binary alone", () => {
  const imageDefault = loadConfig({
    GROK_MCP_CLI: "legacy",
    GROK_BINARY: UNIFIED_BINARY,
    GROK_MCP_DEFAULT_MODEL: "grok-4.6",
  });
  assert.equal(imageDefault.cliChannel, "legacy");
  assert.equal(imageDefault.grokBinary, LEGACY_BINARY);
  const mock = loadConfig({ GROK_MCP_CLI: "supergrok", GROK_BINARY: "/tmp/mock-grok" });
  assert.equal(mock.cliChannel, "legacy");
  assert.equal(mock.grokBinary, "/tmp/mock-grok");
  const unified = loadConfig({ GROK_BINARY: UNIFIED_BINARY });
  assert.equal(unified.cliChannel, "unified");
  assert.equal(unified.grokBinary, UNIFIED_BINARY);
  assert.deepEqual(buildUsageArgs(), ["--no-leader", "usage", "--json"]);
  assert.match(explainLegacyAuth("/root/.grok/auth.json", false), /1\.0\.106/);
  assert.match(explainLegacyAuth("/root/.grok/auth.json", false), /GROK_HOME/);
  assert.match(explainLegacyAuth("/root/.grok/auth.json", true), /SuperGrok/);
  assert.match(
    explainLegacyUsage("Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead.") ?? "",
    /不读账号/,
  );
  assert.equal(explainLegacyUsage("ok"), undefined);
  const legacyDefault = loadConfig({
    GROK_MCP_CLI: "legacy",
    GROK_BINARY: UNIFIED_BINARY,
    GROK_MCP_DEFAULT_MODEL: "grok-4.7",
  });
  assert.equal(legacyDefault.defaultModel, "grok-4.7");
  assert.equal(legacyDefault.warnings.join("\n").includes("unknown model id"), false);
  const legacyOther = loadConfig({
    GROK_MCP_CLI: "legacy",
    GROK_BINARY: UNIFIED_BINARY,
    GROK_MCP_DEFAULT_MODEL: "grok-4.5",
  });
  assert.equal(legacyOther.defaultModel, "grok-4.5");
  const listed = parseModelIds(
    "You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.7-build-fast\n  - grok-4.6\n  - grok-4.5\n",
  );
  assert.deepEqual(listed.ids, ["grok-4.7", "grok-4.7-build-fast", "grok-4.6", "grok-4.5"]);
  assert.equal(listed.starred, "grok-4.7");
});

test("blank XAI_API_KEY is removed and a missing GROK_HOME uses the mount", () => {
  const root = mkdtempSync(path.join(tmpdir(), "grok-mcp-env-"));
  const mount = path.join(root, "mounted-grok");
  mkdirSync(mount);
  const sanitized = sanitizeChildEnv(
    {
      HOME: "/root",
      XAI_API_KEY: "  ",
      GROK_HOME: "/Users/you/.grok",
    },
    mount,
  );
  assert.equal(sanitized.GROK_LEADER_SOCKET, "/tmp/grok-mcp-leader.sock");
  assert.equal("XAI_API_KEY" in sanitized, false);
  assert.equal(sanitized.GROK_HOME, mount);
  assert.equal(sanitized.XDG_CONFIG_HOME, `${mount}/xdg`);

  const kept = sanitizeChildEnv(
    {
      HOME: "/home/you",
      XAI_API_KEY: "xai-real",
      GROK_HOME: mount,
    },
    "/missing/mount",
  );
  assert.equal(kept.XAI_API_KEY, "xai-real");
  assert.equal(kept.GROK_HOME, mount);
  assert.equal(kept.XDG_CONFIG_HOME, `${mount}/xdg`);

  const explicit = sanitizeChildEnv(
    {
      HOME: "/root",
      GROK_HOME: mount,
      XDG_CONFIG_HOME: "/keep/xdg",
    },
    "/missing/mount",
  );
  assert.equal(explicit.XDG_CONFIG_HOME, "/keep/xdg");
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
