import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import type { AppConfig, Effort, OutputFormat } from "./config.js";
import { parseGrokOutput, type ParsedGrokOutput } from "./parse.js";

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
    env: process.env,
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
