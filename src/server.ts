import { existsSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  buildHeadlessArgs,
  buildModelsArgs,
  buildSessionsArgs,
  buildUsageArgs,
  reviewPrompt,
} from "./argv.js";
import { EFFORTS, PERMISSION_MODES, SANDBOXES, type AppConfig, type Effort, type OutputFormat } from "./config.js";
import { explainAuthFailure, describeAuthFile, explainBwrapFailure, explainEffortIgnored, explainLegacyAuth, explainLegacyUsage, looksUnauthenticated, parseWhoami, cursorAuthPaths, oidcSlotFlags, type WhoamiReport } from "./parse.js";
import { callPayload, executeGrok, type GrokCall } from "./runner.js";

const FORMAT_VALUES = ["json", "streaming-json", "streaming-messages-json", "stream-json", "plain"] as const;

const CALL_HINT = [
  "CLI names, not aliases.",
  "model: -m (default grok-4.7). effort: --effort none|minimal|low|medium|high|xhigh|max (default high).",
  "permission_mode: default | acceptEdits | auto | dontAsk | bypassPermissions | plan | always-approve | read-only.",
  "always-approve is --always-approve, not a --permission-mode value. read-only is --sandbox read-only plus --permission-mode dontAsk.",
  "sandbox: strict | read-only | workspace | enabled | disabled.",
  "no_plan: --no-plan. Do not combine with permission_mode plan.",
  "output_format: plain | json | streaming-json | streaming-messages-json | stream-json.",
  "Aliases still accepted: yolo=always-approve, auto-review=auto.",
  "Headless calls pass --no-leader so a mounted config with use_leader=true does not wait on the host ~/.grok/leader.sock.",
  "whoami on docker exec is the same: grok --no-leader whoami --format json.",
].join(" ");

function authHint(stderr: string): string {
  const home = (process.env.GROK_HOME ?? "").trim() || "/root/.grok";
  const authPath = `${home}/auth.json`;
  return explainAuthFailure(stderr, existsSync(authPath), authPath);
}

function asText(payload: unknown, isError: boolean) {
  return {
    isError,
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function failure(message: string, extra: Record<string, unknown> = {}) {
  return asText({ ok: false, text: message, ...extra }, true);
}

function annotateAuth(call: GrokCall): GrokCall {
  let next = call;
  const blob = `${call.text}\n${call.stdout}\n${call.stderr}`;
  if (looksUnauthenticated(blob)) {
    next = { ...next, text: `${next.text}\n\n${authHint(call.stderr)}` };
  }
  const bwrap = explainBwrapFailure(`${call.stderr}\n${call.stdout}`);
  if (bwrap && !call.ok) {
    next = { ...next, text: `${next.text}\n\n${bwrap}` };
  }
  const effort = explainEffortIgnored(`${call.stderr}\n${call.stdout}\n${call.text}`);
  if (effort) {
    next = { ...next, text: `${next.text}\n\n${effort}` };
  }
  return next;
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
    permissionMode?: string;
    sandbox?: string;
    alwaysApprove?: boolean;
    noPlan?: boolean;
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
        permissionMode: input.permissionMode,
        sandbox: input.sandbox,
        alwaysApprove: input.alwaysApprove,
        noPlan: input.noPlan,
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
    callPayload(annotateAuth(call), {
      binary: config.grokBinary,
      permissionCeiling: config.permissionCeiling,
      permissionMode: built.permissionMode,
      sandbox: built.sandbox ?? null,
      sandboxEnforced: built.sandboxEnforced,
      sandboxNote: built.sandboxNote,
      alwaysApprove: built.alwaysApprove,
      hint: built.sandboxNote ? `${CALL_HINT} ${built.sandboxNote}` : CALL_HINT,
    }),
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
        `CLI channel is ${config.cliChannel} (${config.grokBinary}). unified bills cursor.com. legacy is /usr/local/bin/grok-legacy and bills the grok.com SuperGrok pool.`,
        `Default effort is ${config.defaultEffort} (--effort). CLI footer "Grok 4.7 (high)" means model grok-4.7 and effort high.`,
        `Permission ceiling is ${config.permissionCeiling}. Modes: ${PERMISSION_MODES.join(", ")}.`,
        "read-only passes --sandbox read-only --permission-mode dontAsk when bwrap can create a namespace. " +
        "If it cannot (Docker default: Operation not permitted), --sandbox is omitted and sandboxEnforced is false. Tool allows stay Read, Grep, Glob.",
        "auto passes --permission-mode auto. plan passes --permission-mode plan. no_plan passes --no-plan.",
        `Sandbox profiles: ${SANDBOXES.join(", ")}.`,
        CALL_HINT,
        "New sessions omit session_id. session_id resumes (--resume). continue uses --continue.",
        "new_session creates a UUID session (--session-id) and does not resume.",
        "Prefer the sessionId returned by grok_query when calling grok_resume.",
        'Login: mount ~/.grok at /root/.grok. Never pass an empty XAI_API_KEY.',
      ].join(" "),
    },
  );

  const common = {
    model: z
      .string()
      .optional()
      .describe("Override -m. Omit to use the server default (grok-4.7 unless GROK_MCP_DEFAULT_MODEL is set). The TUI footer name Grok 4.7 is this id."),
    effort: z
      .enum(EFFORTS)
      .optional()
      .describe("CLI --effort (alias --reasoning-effort): none, minimal, low, medium, high, xhigh, max. Default high. Sign in with Grok still bills cursor.com included usage, not the grok.com SuperGrok weekly pool, until cursor.com/unify checkout. The CLI ignores --effort when that catalog has no levels."),
    cwd: z
      .string()
      .optional()
      .describe("Working directory inside the server filesystem. Passed as --cwd. In Docker this is the mounted path, usually under /workspace."),
  };

  const permissionFields = {
    permission_mode: z
      .string()
      .optional()
      .describe(
        "CLI permission_mode. Values: default, acceptEdits, auto, dontAsk, bypassPermissions, plan, always-approve, read-only. " +
          "always-approve sends --always-approve (aliases yolo, always_approve). " +
          "auto sends --permission-mode auto (alias auto-review). " +
          "read-only sends --sandbox read-only and --permission-mode dontAsk when namespaces work. " +
          "Inside default Docker, bwrap cannot create a namespace, so --sandbox is omitted and the result says sandboxEnforced=false. " +
          "That does not raise the permission ceiling. " +
          "acceptEdits, dontAsk, bypassPermissions, plan, default match --permission-mode. " +
          "Cannot exceed GROK_MCP_PERMISSION_CEILING. " +
          CALL_HINT,
      ),
    sandbox: z
      .enum(SANDBOXES)
      .optional()
      .describe(
        "CLI --sandbox: strict, read-only, workspace, enabled, disabled. " +
          "A read-only ceiling rejects workspace, enabled, and disabled. " +
          "permission_mode read-only forces --sandbox read-only.",
      ),
    always_approve: z
      .boolean()
      .optional()
      .describe("When true, pass --always-approve. Same as permission_mode always-approve. Refused when the ceiling is below always-approve."),
    no_plan: z
      .boolean()
      .optional()
      .describe("When true, pass --no-plan. Cannot be combined with permission_mode plan."),
  };

  server.registerTool(
    "grok_query",
    {
      title: "Grok query",
      description:
        "Single headless Grok CLI turn: grok --no-auto-update --no-alt-screen -p <prompt> -m <model> --effort <level> --output-format json. " +
        "Model defaults to grok-4.7 and effort defaults to high (the CLI footer \"Grok 4.7 (high)\"). " +
        "Omit session_id to start a new session and read sessionId from the result. " +
        "session_id resumes that session (--resume). continue=true continues the latest session in cwd (--continue) and cannot be combined with session_id. " +
        "new_session=true creates a session with --session-id (UUID; generated when session_id is omitted) instead of resuming. " +
        CALL_HINT,
      inputSchema: {
        prompt: z.string().min(1).describe("Prompt passed to grok -p. Not interpreted by a shell."),
        ...common,
        ...permissionFields,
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
          .describe("grok --output-format. Default json. Also plain, streaming-json, streaming-messages-json, stream-json."),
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
          permissionMode: args.permission_mode,
          sandbox: args.sandbox,
          alwaysApprove: args.always_approve,
          noPlan: args.no_plan === true,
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
        ...permissionFields,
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
          permissionMode: args.permission_mode,
          sandbox: args.sandbox,
          alwaysApprove: args.always_approve,
          noPlan: args.no_plan === true,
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
        ...permissionFields,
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
          permissionMode: args.permission_mode,
          sandbox: args.sandbox,
          alwaysApprove: args.always_approve,
          noPlan: args.no_plan === true,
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
        "When the CLI is not logged in it still returns a fallback list and this tool reports that as an error. " +
        "Login is ~/.grok/auth.json. unified reads cursor::session (`grok login`). " +
        "GROK_MCP_CLI=legacy reads the https://auth.x.ai:: slot (`grok-legacy login`) and bills SuperGrok. " +
        "An empty XAI_API_KEY overrides the mount. " +
        CALL_HINT,
      inputSchema: {},
    },
    async () => {
      let call: GrokCall;
      try {
        call = await executeGrok(config, buildModelsArgs(), { format: "plain" });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      const annotated = annotateAuth(call);
      const unauth = looksUnauthenticated(`${call.stdout}\n${call.stderr}`);
      const ok = call.ok && !unauth;
      const home = (process.env.GROK_HOME ?? "").trim() || "/root/.grok";
      const authPath = `${home}/auth.json`;
      const stderrTail = call.stderr
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => /warn|error|auth|login|credential/i.test(line))
        .slice(-12);
      const authFile = describeAuthFile(authPath);
      const probe = unauth ? await loginProbe(config, home) : undefined;
      const oidc = oidcSlotFlags(authFile);
      return asText(
        callPayload(
          { ...annotated, ok, text: annotated.text || call.stdout.trim() },
          {
            unauthenticated: unauth,
            hint: unauth
              ? config.cliChannel === "legacy"
                ? explainLegacyAuth(authPath, Boolean(oidc.oidcHasKey))
                : explainAuthFailure(call.stderr, authFile.exists, authPath, {
                    whoami: probe?.whoami,
                    version: probe?.version,
                    cursorAuth: probe?.cursorAuth,
                    ...oidc,
                  })
              : CALL_HINT,
            ...(unauth
              ? {
                  authFile,
                  stderrTail,
                  whoami: probe?.whoami,
                  version: probe?.version,
                  cursorAuth: probe?.cursorAuth,
                }
              : {}),
          },
        ),
        !ok,
      );
    },
  );

  server.registerTool(
    "grok_usage",
    {
      title: "Show Grok plan usage",
      description:
        "Run `grok usage --json` on the selected CLI. " +
        "legacy grok 1.0.106 on the shell route exits with \"can't show your plan's usage here yet\" without reading the account. That is not a logout and not the cursor.com meter. " +
        "The SuperGrok slot is a non-empty key under https://auth.x.ai:: in auth.json. " +
        "The default unified binary reports the Cursor meter. Does not change which binary a later grok_query uses.",
      inputSchema: {},
    },
    async () => {
      let call: GrokCall;
      try {
        call = await executeGrok(config, buildUsageArgs(), { format: "plain" });
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      const legacyUsage = config.cliChannel === "legacy" ? explainLegacyUsage(`${call.stderr}\n${call.stdout}`) : undefined;
      return asText(
        callPayload(annotateAuth(call), {
          cli: config.cliChannel,
          binary: config.grokBinary,
          hint:
            legacyUsage ??
            (config.cliChannel === "legacy"
              ? "Stable grok-legacy. A JSON body here is only the plan meter when the CLI actually printed one. 1.0.106 usually does not. The SuperGrok login is the https://auth.x.ai:: slot."
              : "Unified grok. This JSON is the Cursor meter, not grok.com SuperGrok. Set GROK_MCP_CLI=legacy to read the other binary."),
        }),
        !call.ok,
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
        "Always runs with --permission-mode dontAsk. " +
        "--sandbox read-only is added only when bwrap can create a namespace. " +
        "When Docker blocks that (Operation not permitted), the flag is omitted and sandboxEnforced is false. " +
        "Model still defaults to grok-4.7 and effort still defaults to high.",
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

async function loginProbe(
  config: AppConfig,
  home: string,
): Promise<{
  whoami?: WhoamiReport;
  version?: string;
  cursorAuth: Array<{ path: string; exists: boolean; bytes?: number; keys?: string[]; valueTypes?: Record<string, string>; tokenFields?: Record<string, string[]> }>;
}> {
  let whoami: WhoamiReport | undefined;
  let version: string | undefined;
  try {
    if (config.cliChannel !== "legacy") {
      const call = await executeGrok(config, ["--no-leader", "whoami", "--format", "json"], { format: "plain" });
      whoami = parseWhoami(`${call.stdout}\n${call.stderr}`);
    }
  } catch {
    whoami = undefined;
  }
  try {
    const call = await executeGrok(config, ["--no-leader", "--version"], { format: "plain" });
    version = `${call.stdout}\n${call.stderr}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith("grok "));
  } catch {
    version = undefined;
  }
  const cursorAuth = cursorAuthPaths(process.env, home).map((authPath) => {
    const described = describeAuthFile(authPath);
    return {
      path: described.path,
      exists: described.exists,
      bytes: described.bytes,
      keys: described.keys,
      valueTypes: described.valueTypes,
      tokenFields: described.tokenFields,
    };
  });
  return { whoami, version, cursorAuth };
}
