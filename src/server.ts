import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  buildHeadlessArgs,
  buildModelsArgs,
  buildSessionsArgs,
  reviewPrompt,
} from "./argv.js";
import { EFFORTS, type AppConfig, type Effort, type OutputFormat } from "./config.js";
import { looksUnauthenticated } from "./parse.js";
import { callPayload, executeGrok, type GrokCall } from "./runner.js";

const FORMAT_VALUES = ["json", "streaming-json", "plain"] as const;

function asText(payload: unknown, isError: boolean) {
  return {
    isError,
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function failure(message: string, extra: Record<string, unknown> = {}) {
  return asText({ ok: false, text: message, ...extra }, true);
}

async function runHeadless(
  config: AppConfig,
  input: {
    prompt: string;
    model?: string;
    effort?: Effort;
    sessionId?: string;
    continueSession?: boolean;
    newSession?: boolean;
    cwd?: string;
    outputFormat?: OutputFormat;
    kind?: "query" | "review";
  },
  state: { lastSessionId?: string },
) {
  let built;
  try {
    built = buildHeadlessArgs(
      {
        prompt: input.prompt,
        model: input.model,
        effort: input.effort,
        sessionId: input.sessionId,
        continueSession: input.continueSession,
        newSession: input.newSession,
        cwd: input.cwd,
        outputFormat: input.outputFormat,
        kind: input.kind,
      },
      config,
    );
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }

  let call: GrokCall;
  try {
    call = await executeGrok(config, built.args, {
      model: built.model,
      effort: built.effort,
      cwd: built.cwd,
      format: input.outputFormat ?? "json",
    });
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error), {
      argv: built.args,
      model: built.model,
      effort: built.effort,
    });
  }

  if (call.sessionId) state.lastSessionId = call.sessionId;
  return asText(
    callPayload(call, { binary: config.grokBinary, permissionCeiling: config.permissionCeiling }),
    !call.ok,
  );
}

export function createGrokMcpServer(config: AppConfig): McpServer {
  const state: { lastSessionId?: string } = {};
  const server = new McpServer(
    { name: "grok-cli-mcp", version: readVersion() },
    {
      instructions: [
        "Wraps the official Grok CLI in headless mode.",
        `Calls that omit model always pass -m ${config.defaultModel}.`,
        `Default effort is ${config.defaultEffort} (--effort).`,
        `Permission ceiling is ${config.permissionCeiling} (read-only | default | yolo).`,
        "New sessions omit session_id. session_id resumes (--resume). continue uses --continue.",
        "new_session creates a UUID session (--session-id) and does not resume.",
        "Prefer the sessionId returned by grok_query when calling grok_resume.",
      ].join(" "),
    },
  );

  const common = {
    model: z
      .string()
      .optional()
      .describe("Override model id. When omitted, the server forces -m to the default (grok-4.7 unless GROK_MCP_DEFAULT_MODEL is set)."),
    effort: z
      .enum(EFFORTS)
      .optional()
      .describe("Reasoning effort forwarded as --effort. Default comes from GROK_MCP_DEFAULT_EFFORT (high)."),
    cwd: z
      .string()
      .optional()
      .describe("Working directory inside the server filesystem. Passed as --cwd. In Docker this is the mounted path, usually under /workspace."),
  };

  server.registerTool(
    "grok_query",
    {
      title: "Grok query",
      description:
        "Single headless Grok CLI turn: grok --no-auto-update --no-alt-screen -p <prompt> -m <model> --effort <level> --output-format json. " +
        "Model defaults to grok-4.7. Omit session_id to start a new session and read sessionId from the result. " +
        "session_id resumes that session (--resume). continue=true continues the latest session in cwd (--continue) and cannot be combined with session_id. " +
        "new_session=true creates a session with --session-id (UUID; generated when session_id is omitted) instead of resuming.",
      inputSchema: {
        prompt: z.string().min(1).describe("Prompt passed to grok -p. Not interpreted by a shell."),
        ...common,
        session_id: z
          .string()
          .optional()
          .describe("Resume this session (--resume), or, when new_session is true, the UUID for a new session (--session-id)."),
        continue: z
          .boolean()
          .optional()
          .describe("Continue the most recent session in cwd (--continue). Mutually exclusive with session_id."),
        new_session: z
          .boolean()
          .optional()
          .describe("Create a new session id instead of resuming. Uses --session-id."),
        output_format: z
          .enum(FORMAT_VALUES)
          .optional()
          .describe("grok --output-format. Default json. streaming-json is assembled from NDJSON events. plain skips JSON parsing."),
      },
    },
    async (args) =>
      runHeadless(
        config,
        {
          prompt: args.prompt,
          model: args.model,
          effort: args.effort,
          sessionId: args.session_id,
          continueSession: args.continue === true,
          newSession: args.new_session === true,
          cwd: args.cwd,
          outputFormat: args.output_format,
          kind: "query",
        },
        state,
      ),
  );

  server.registerTool(
    "grok_continue",
    {
      title: "Continue Grok session",
      description:
        "Continue the most recent Grok session in cwd (`grok -c` / `--continue`) with a new prompt. " +
        "Still forces -m (default grok-4.7) and --effort.",
      inputSchema: {
        prompt: z
          .string()
          .optional()
          .describe("Next user turn. Defaults to 'Continue.' so headless mode always receives -p."),
        ...common,
      },
    },
    async (args) =>
      runHeadless(
        config,
        {
          prompt: args.prompt?.trim() ? args.prompt : "Continue.",
          model: args.model,
          effort: args.effort,
          continueSession: true,
          cwd: args.cwd,
          kind: "query",
        },
        state,
      ),
  );

  server.registerTool(
    "grok_resume",
    {
      title: "Resume Grok session",
      description:
        "Resume a Grok session by id or title (`grok --resume <session_id>`) and send a prompt. " +
        "Still forces -m (default grok-4.7) and --effort.",
      inputSchema: {
        session_id: z.string().min(1).describe("Session id (or title) passed to --resume."),
        prompt: z
          .string()
          .optional()
          .describe("Next user turn. Defaults to 'Continue.'."),
        ...common,
      },
    },
    async (args) =>
      runHeadless(
        config,
        {
          prompt: args.prompt?.trim() ? args.prompt : "Continue.",
          model: args.model,
          effort: args.effort,
          sessionId: args.session_id,
          cwd: args.cwd,
          kind: "query",
        },
        state,
      ),
  );

  server.registerTool(
    "grok_models",
    {
      title: "List Grok models",
      description:
        "List models known to the local Grok CLI (`grok models`). " +
        "When the CLI is not logged in it still returns a fallback list and this tool reports that as an error.",
      inputSchema: {},
    },
    async () => {
      let call: GrokCall;
      try {
        call = await executeGrok(config, buildModelsArgs(), { format: "plain" });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      const unauth = looksUnauthenticated(call.stdout);
      const ok = call.ok && !unauth;
      return asText(
        callPayload({ ...call, ok, text: call.stdout.trim() || call.text }, { unauthenticated: unauth }),
        !ok,
      );
    },
  );

  server.registerTool(
    "grok_sessions",
    {
      title: "List Grok sessions",
      description:
        "List or search local Grok CLI sessions (`grok sessions list` / `grok sessions search`). " +
        "Pass query to search summaries and first prompts. Sessions live in the mounted ~/.grok directory.",
      inputSchema: {
        query: z.string().optional().describe("Search query. Omit to list recent sessions."),
        limit: z.number().int().min(1).max(500).optional().describe("Maximum sessions (--limit)."),
        all: z
          .boolean()
          .optional()
          .describe("Include sessions from every directory (--all). Only valid when query is omitted."),
        cwd: z.string().optional().describe("Directory whose sessions are listed. Defaults to the server cwd."),
      },
    },
    async (args) => {
      let argv: string[];
      try {
        argv = buildSessionsArgs({ query: args.query, limit: args.limit, all: args.all });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      let call: GrokCall;
      try {
        call = await executeGrok(config, argv, { cwd: args.cwd, format: "plain" });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error), { argv });
      }
      return asText(callPayload({ ...call, text: call.stdout.trim() || call.text }), !call.ok);
    },
  );

  server.registerTool(
    "grok_review",
    {
      title: "Review git diff",
      description:
        "Ask Grok for a structured review of the working tree diff. " +
        "Always runs with --sandbox read-only and --permission-mode dontAsk, even if the ceiling is yolo. " +
        "Requires bubblewrap (bwrap) inside the environment so the sandbox can be enforced. " +
        "Model still defaults to grok-4.7.",
      inputSchema: {
        focus: z.string().optional().describe("Extra review instructions appended to the prompt."),
        ...common,
      },
    },
    async (args) =>
      runHeadless(
        config,
        {
          prompt: reviewPrompt(args.focus),
          model: args.model,
          effort: args.effort,
          cwd: args.cwd,
          kind: "review",
        },
        state,
      ),
  );

  return server;
}

function readVersion(): string {
  return "0.1.0";
}
