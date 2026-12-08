import { existsSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { AppConfig, Effort, OutputFormat } from "./config.js";
import { parseGrokOutput, type ParsedGrokOutput } from "./parse.js";

const warned = new Set<string>();

function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.error(`grok-cli-mcp: ${message}`);
}

/**
 * Env passed to the `grok` child.
 *
 * A blank `XAI_API_KEY` is still "set". The CLI then prefers API-key auth
 * over the session in `~/.grok` and returns "You are not authenticated".
 * Drop it so a mounted login directory wins.
 *
 * `GROK_HOME` must be a directory that exists inside this environment.
 * Host paths such as `/Users/you/.grok` are not visible in Docker; when
 * `HOME=/root` (or that path is missing) and `/root/.grok` exists, use the mount.
 */
export function sanitizeChildEnv(
  env: NodeJS.ProcessEnv,
  mount = "/root/.grok",
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };

  if (!(next.GROK_LEADER_SOCKET ?? "").trim()) {
    // Do not attach to the host's ~/.grok/leader.sock that comes in on the mount.
    next.GROK_LEADER_SOCKET = "/tmp/grok-mcp-leader.sock";
  }

  if (typeof next.XAI_API_KEY === "string" && next.XAI_API_KEY.trim() === "") {
    delete next.XAI_API_KEY;
    warnOnce("ignored empty XAI_API_KEY so it does not override ~/.grok login");
  }

  const home = (next.HOME ?? "").trim();
  const requested = (next.GROK_HOME ?? "").trim();
  const requestedOk = requested !== "" && existsSync(requested);
  const mountOk = existsSync(mount);
  const homeIsContainer = home === "" || home === "/root";

  if (requestedOk) return withUnifiedConfigHome(next);

  if (mountOk && (homeIsContainer || requested !== "")) {
    if (requested && requested !== mount) {
      warnOnce(`GROK_HOME=${requested} is not available here; using ${mount}`);
    }
    next.GROK_HOME = mount;
    if (!home) next.HOME = "/root";
    return withUnifiedConfigHome(next);
  }

  if (requested && home) {
    const fallback = path.join(home, ".grok");
    warnOnce(`GROK_HOME=${requested} does not exist; using ${fallback}`);
    next.GROK_HOME = fallback;
  }

  return withUnifiedConfigHome(next);
}

/**
 * Unified grok 2.x whoami reads the Cursor credential
 * (`$XDG_CONFIG_HOME/cursor/auth.json`), not the public CLI's OIDC slot in
 * auth.json. Keep that file under the mounted GROK_HOME so `grok login`
 * inside the container survives without a second volume.
 */
function withUnifiedConfigHome(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const grokHome = (env.GROK_HOME ?? "").trim();
  if (grokHome && !(env.XDG_CONFIG_HOME ?? "").trim()) {
    env.XDG_CONFIG_HOME = path.join(grokHome, "xdg");
  }
  return env;
}

export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
}

export interface GrokCall {
  argv: string[];
  model?: string;
  effort?: Effort;
  cwd: string;
  format: OutputFormat;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  parsed: ParsedGrokOutput;
  ok: boolean;
  text: string;
  sessionId?: string;
}

export function runProcess(
  binary: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; maxStdoutBytes: number },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    let settled = false;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutLen = 0;
    let stderrLen = 0;
    let timedOut = false;

    const child = spawn(binary, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        timedOut,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        spawnError,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => child.kill("SIGKILL"), 1000);
      killTimer.unref?.();
    }, options.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutLen += chunk.length;
      if (stdoutLen > options.maxStdoutBytes) {
        stderrChunks.push(Buffer.from("\n[grok-cli-mcp] stdout exceeded limit\n"));
        child.kill("SIGKILL");
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrLen += chunk.length;
      if (stderrLen > options.maxStdoutBytes) return;
      stderrChunks.push(chunk);
    });
    child.on("error", (error) => {
      finish(null, error.message);
    });
    child.on("close", (code) => finish(code));
  });
}

export async function executeGrok(
  config: AppConfig,
  args: string[],
  meta: { model?: string; effort?: Effort; cwd?: string; format: OutputFormat },
): Promise<GrokCall> {
  const cwd = meta.cwd || config.defaultCwd;
  if (!existsSync(cwd)) {
    throw new Error(`cwd does not exist: ${cwd}`);
  }

  const exec = await runProcess(config.grokBinary, args, {
    cwd,
    env: sanitizeChildEnv(process.env),
    timeoutMs: config.timeoutMs,
    maxStdoutBytes: config.maxStdoutBytes,
  });

  const stderr = exec.spawnError ? `${exec.stderr}${exec.spawnError}` : exec.stderr;
  const parsed = parseGrokOutput(exec.stdout, meta.format);
  const ok = !exec.timedOut && !exec.spawnError && exec.exitCode === 0 && parsed.ok;
  const text = parsed.text || exec.stdout.trim();

  return {
    argv: args,
    model: meta.model,
    effort: meta.effort,
    cwd,
    format: meta.format,
    exitCode: exec.exitCode,
    stdout: exec.stdout,
    stderr,
    timedOut: exec.timedOut,
    parsed,
    ok,
    text,
    sessionId: parsed.sessionId,
  };
}

export function callPayload(call: GrokCall, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: call.ok,
    exitCode: call.exitCode,
    parsed: call.parsed.parsed,
    model: call.model,
    effort: call.effort,
    sessionId: call.sessionId ?? null,
    stopReason: call.parsed.stopReason,
    text: call.text,
    timedOut: call.timedOut,
    cwd: call.cwd,
    argv: call.argv,
    stderr: call.stderr.trim() ? call.stderr : undefined,
    stdout: call.stdout,
    ...extra,
  };
}
