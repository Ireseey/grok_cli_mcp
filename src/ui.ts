import { existsSync } from "node:fs";
import type { Express, Request, Response } from "express";
import { buildUsageArgs } from "./argv.js";
import type { AppConfig } from "./config.js";
import { cursorAuthKind } from "./parse.js";
import { completeTurn, poolKey, poolMode, requireAdminAuth, uiConfigured } from "./openai.js";
import { executeGrok, sanitizeChildEnv } from "./runner.js";

const PAGE = `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>grok-cli-mcp</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #12110e;
    --panel: #1c1a16;
    --ink: #ece6da;
    --muted: #9a9184;
    --line: #343028;
    --accent: #d7b48a;
    --danger: #e08a78;
    --ok: #9cba9a;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 15px/1.5 ui-sans-serif, "Noto Sans SC", "PingFang SC", "Source Han Sans SC", sans-serif;
  }
  main { max-width: 860px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 22px; font-weight: 560; letter-spacing: 0.01em; margin: 0 0 4px; }
  h2 { font-size: 13px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0 0 12px; }
  p.lead { color: var(--muted); margin: 0 0 24px; }
  section {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 18px 18px 16px;
    margin: 0 0 14px;
  }
  label { display: block; color: var(--muted); font-size: 13px; margin-bottom: 6px; }
  input, textarea, button {
    font: inherit;
    color: var(--ink);
    background: #100f0c;
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  input, textarea { width: 100%; padding: 10px 12px; }
  textarea { min-height: 88px; resize: vertical; }
  button {
    background: var(--accent);
    color: #211b14;
    border: 0;
    padding: 8px 14px;
    cursor: pointer;
    font-weight: 600;
  }
  button.ghost { background: transparent; color: var(--ink); border: 1px solid var(--line); }
  .row { display: flex; gap: 8px; align-items: center; margin-top: 10px; }
  .row button { flex: 0 0 auto; }
  .err { color: var(--danger); min-height: 1.4em; margin: 8px 0 0; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
  .stat { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .stat b { display: block; font-weight: 560; word-break: break-all; }
  .stat span { color: var(--muted); font-size: 12px; }
  pre, code {
    font-family: ui-monospace, "Sarasa Mono SC", "Noto Sans Mono", monospace;
    font-size: 13px;
  }
  pre {
    white-space: pre-wrap;
    word-break: break-all;
    background: #100f0c;
    border-radius: 8px;
    padding: 12px;
    margin: 10px 0 0;
    border: 1px solid var(--line);
  }
  .key { font-family: ui-monospace, monospace; font-size: 14px; letter-spacing: 0.01em; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <h1>grok-cli-mcp</h1>
  <p class="lead">管理页用 BRIDGE_ADMIN_KEY。池密钥是 BRIDGE_API_KEY，只给 /v1 的调用方。</p>
  <section id="gate">
    <label for="key">管理密钥</label>
    <input id="key" type="password" autocomplete="current-password" spellcheck="false">
    <div class="row">
      <button id="enter" type="button">进入</button>
    </div>
    <p class="err" id="err"></p>
  </section>
  <div id="app" hidden>
    <section>
      <h2>状态</h2>
      <div class="grid" id="stats"></div>
    </section>
    <section>
      <h2>池密钥</h2>
      <p id="pool-note"></p>
      <div id="pool-box">
        <div class="key" id="pool"></div>
        <div class="row">
          <button id="copy" type="button">复制</button>
          <span id="copied" hidden>已复制</span>
        </div>
      </div>
      <pre id="curl"></pre>
    </section>
    <section>
      <h2>试一句</h2>
      <label for="prompt">只走这一轮 CLI，权限不超过镜像上限</label>
      <textarea id="prompt">ping</textarea>
      <div class="row">
        <button id="ask" type="button">发送</button>
        <button id="usage" class="ghost" type="button">用量</button>
        <button id="leave" class="ghost" type="button">退出</button>
      </div>
      <p class="err" id="work-err"></p>
      <pre id="out" hidden></pre>
    </section>
  </div>
</main>
<script>
const gate = document.querySelector("#gate");
const app = document.querySelector("#app");
const err = document.querySelector("#err");
const keyEl = document.querySelector("#key");
const store = "grok_mcp_admin";

function headers(key) {
  return { authorization: "Bearer " + key, "content-type": "application/json" };
}

function currentKey() {
  return sessionStorage.getItem(store) || "";
}

async function enter() {
  const key = keyEl.value.trim();
  err.textContent = "";
  if (!key) {
    err.textContent = "先填管理密钥。";
    return;
  }
  sessionStorage.setItem(store, key);
  await load();
}

async function load() {
  const key = currentKey();
  if (!key) return;
  const res = await fetch("/ui/api/status", { headers: headers(key) });
  if (res.status === 401) {
    err.textContent = "管理密钥不对。";
    gate.hidden = false;
    app.hidden = true;
    return;
  }
  if (res.status === 503) {
    err.textContent = "管理页没开。BRIDGE_ADMIN_KEY 是空的。";
    gate.hidden = false;
    app.hidden = true;
    return;
  }
  if (!res.ok) {
    err.textContent = "状态请求失败 (" + res.status + ")";
    return;
  }
  gate.hidden = true;
  app.hidden = false;
  paint(await res.json());
}

function stat(label, value) {
  const el = document.createElement("div");
  el.className = "stat";
  const span = document.createElement("span");
  span.textContent = label;
  const b = document.createElement("b");
  b.textContent = value;
  el.append(span, b);
  return el;
}

function paint(data) {
  const stats = document.querySelector("#stats");
  stats.replaceChildren(
    stat("模型", data.model),
    stat("effort", data.effort),
    stat("CLI", data.cli),
    stat("上限", data.ceiling),
    stat("auth.json", data.authJson ? "有" : "无"),
    stat("池", data.pool === "api" ? "BRIDGE_API_KEY" : "仍用管理密钥")
  );
  const note = document.querySelector("#pool-note");
  const box = document.querySelector("#pool-box");
  const curl = document.querySelector("#curl");
  const origin = location.origin;
  if (data.pool === "api" && data.poolKey) {
    note.textContent = "调用方把下面这把密钥放进 Authorization: Bearer。不要把它当成 XAI_API_KEY，也不要写进仓库。";
    box.hidden = false;
    document.querySelector("#pool").textContent = data.poolKey;
    const body = JSON.stringify({ model: data.model, messages: [{ role: "user", content: "ping" }] });
    curl.textContent = [
      "curl -s " + origin + "/v1/chat/completions \\\\",
      "  -H " + JSON.stringify("Authorization: Bearer " + data.poolKey) + " \\\\",
      "  -H " + JSON.stringify("content-type: application/json") + " \\\\",
      "  -d " + JSON.stringify(body)
    ].join("\\n");
  } else {
    note.textContent = "还没有 BRIDGE_API_KEY。/v1 暂时仍认管理密钥。加上池密钥并重建容器后，/v1 只认那把 gsb- 密钥，管理密钥只开这个页面。";
    box.hidden = true;
    curl.textContent = origin + "/v1/chat/completions";
  }
}

document.querySelector("#enter").addEventListener("click", () => { void enter(); });
keyEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void enter();
});
document.querySelector("#copy").addEventListener("click", async () => {
  const value = document.querySelector("#pool").textContent || "";
  try {
    await navigator.clipboard.writeText(value);
    const copied = document.querySelector("#copied");
    copied.hidden = false;
  } catch {
    document.querySelector("#work-err").textContent = "复制失败，密钥已经显示在上面。";
  }
});
document.querySelector("#ask").addEventListener("click", async () => {
  const out = document.querySelector("#out");
  const work = document.querySelector("#work-err");
  work.textContent = "";
  out.hidden = false;
  out.textContent = "…";
  const res = await fetch("/ui/api/chat", {
    method: "POST",
    headers: headers(currentKey()),
    body: JSON.stringify({ prompt: document.querySelector("#prompt").value })
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    out.textContent = body.error || ("失败 " + res.status);
    return;
  }
  out.textContent = body.text || "";
});
document.querySelector("#usage").addEventListener("click", async () => {
  const out = document.querySelector("#out");
  const work = document.querySelector("#work-err");
  work.textContent = "";
  out.hidden = false;
  out.textContent = "…";
  const res = await fetch("/ui/api/usage", { headers: headers(currentKey()) });
  const body = await res.json().catch(() => ({}));
  out.textContent = body.text || body.error || ("失败 " + res.status);
});
document.querySelector("#leave").addEventListener("click", () => {
  sessionStorage.removeItem(store);
  location.reload();
});
if (currentKey()) void load();
</script>
</body>
</html>`;

function homeBits(): { grokHome: string; authJson: boolean; cursor: string } {
  const child = sanitizeChildEnv(process.env);
  const grokHome = (child.GROK_HOME ?? "").trim();
  const xdg = (child.XDG_CONFIG_HOME ?? "").trim();
  const home = (child.HOME ?? "").trim() || "/root";
  const cursor = cursorAuthKind({ ...child, HOME: home, XDG_CONFIG_HOME: xdg }, grokHome);
  return {
    grokHome,
    authJson: grokHome ? existsSync(`${grokHome}/auth.json`) : false,
    cursor,
  };
}

export function registerUi(app: Express, config: AppConfig): void {
  const page = (_req: Request, res: Response) => {
    res.type("html").send(PAGE);
  };
  app.get("/ui", page);
  app.get("/ui/", page);

  app.get("/ui/api/status", requireAdminAuth, (_req, res) => {
    const home = homeBits();
    const mode = poolMode();
    res.json({
      ok: true,
      ui: uiConfigured(),
      model: config.defaultModel,
      effort: config.defaultEffort,
      cli: config.cliChannel,
      binary: config.grokBinary,
      ceiling: config.permissionCeiling,
      authJson: home.authJson,
      cursorAuth: home.cursor,
      pool: mode,
      poolKey: mode === "api" ? poolKey() : null,
    });
  });

  app.post("/ui/api/chat", requireAdminAuth, async (req, res) => {
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (!prompt) {
      res.status(400).json({ ok: false, error: "prompt is empty" });
      return;
    }
    try {
      const turn = await completeTurn(config, { messages: [{ role: "user", content: prompt }] });
      res.json({ ok: true, text: turn.text, model: turn.model });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      res.status(status).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/ui/api/usage", requireAdminAuth, async (_req, res) => {
    try {
      const call = await executeGrok(config, buildUsageArgs(), { format: "plain" });
      res.status(call.ok ? 200 : 502).json({
        ok: call.ok,
        text: (call.stdout || call.text || call.stderr).trim(),
        cli: config.cliChannel,
      });
    } catch (error) {
      res.status(502).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}
